import type { AppError, ClientMsg, CoreEndpoint, CoreEvent, ServerMsg } from '@factorai/types';
import { formatError, isAppError } from './errors';
import { decodeFrame, encodeFrame, encodeResize, Op } from './frames';

// The renderer's side of qursor-core's socket
// (docs/superpowers/specs/2026-11-26-local-core-design.md §3-§4): JSON for
// control, binary frames for terminal bytes in both directions.

export type Payload<E extends CoreEvent['event']> = Extract<CoreEvent, { event: E }>['payload'];

/** `url` is the endpoint of the current or last connection (loopback, never the
 *  secret); `since` is when `state` was entered; `error` the last drop or refusal. */
export type CoreStatus = {
	state: 'connecting' | 'connected' | 'failed';
	url?: string;
	since: number;
	error?: string;
};

export interface CoreClient {
	/** The same object until something changes, so it can be a store snapshot. */
	status(): CoreStatus;
	onStatus(cb: (s: CoreStatus) => void): () => void;
	request<T>(method: string, params?: unknown): Promise<T>;
	on<E extends CoreEvent['event']>(event: E, cb: (payload: Payload<E>) => void): () => void;
	/** `slot` follows the terminal across a reconnect, which re-attaches it on a
	 *  new one; read it at each `write`/`resize` rather than keeping a copy.
	 *  `snapshot` asks the core for what the terminal shows now, delivered to
	 *  `onOutput` ahead of its output: for an xterm that has never had a byte.
	 *  A slot a spawn handed back needs none. A re-attach asks for one too,
	 *  preceded by a full reset, so output written while disconnected is shown
	 *  (F51). */
	attach(
		terminalId: string,
		onOutput: (bytes: Uint8Array) => void,
		opts?: { snapshot?: boolean },
	): Promise<{ readonly slot: number; detach(): void }>;
	write(slot: number, bytes: Uint8Array): void;
	resize(slot: number, cols: number, rows: number): void;
	setVisible(terminalId: string, visible: boolean): void;
	/** Drop the connection for good: no retry, every request fails from now on. */
	close(): void;
}

/** One connection's transport, as `openSocket` gives it. Calls `on` until
 *  `close`, never after. */
export interface CoreSocket {
	send(data: string | Uint8Array<ArrayBuffer>): void;
	close(): void;
}

export interface SocketEvents {
	open(): void;
	/** A string is a JSON message; an `ArrayBuffer` a terminal frame. */
	message(data: string | ArrayBuffer): void;
	closed(): void;
	error(): void;
}

export interface ConnectOptions {
	/** Sent in `hello`. */
	appVersion?: string;
	/** The transport; a browser WebSocket to `endpoint.url` when absent. */
	openSocket?: (endpoint: CoreEndpoint, on: SocketEvents) => CoreSocket;
	/** A phone's session (F52): the transport signed in before it opened, so no
	 *  `hello` is sent and the core's `ready` ends the handshake; terminal
	 *  visibility is the desktop's to set, never a phone's. */
	phone?: boolean;
}

/** A browser WebSocket. A throw from the constructor reaches `connectCore`,
 *  which retries. */
function webSocket(endpoint: CoreEndpoint, on: SocketEvents): CoreSocket {
	const sock = new WebSocket(endpoint.url);
	sock.binaryType = 'arraybuffer';
	sock.onopen = () => on.open();
	sock.onmessage = (e: MessageEvent) => on.message(e.data as string | ArrayBuffer);
	sock.onclose = () => on.closed();
	sock.onerror = () => on.error();
	return {
		send: (data) => sock.send(data),
		close() {
			sock.onopen = sock.onmessage = sock.onclose = sock.onerror = null;
			sock.close();
		},
	};
}

const PROTOCOL_VERSION = 1;
const PING_MS = 10_000;
/** Two ping windows with nothing arriving (§3). */
const SILENCE_MS = 2 * PING_MS;
const BACKOFF_MIN_MS = 100;
const BACKOFF_MAX_MS = 2_000;
/** Connections the core closes before its `server_info` — a wrong secret —
 *  before the client gives up rather than retry forever. */
const MAX_REFUSALS = 3;
/** Output held for slots not bound yet, all slots together. A snapshot is not
 *  counted: the core caps it already, and it is the screen the pane reopens to. */
const EARLY_MAX = 1024 * 1024;
/** RIS: a full reset, scrollback included, ahead of a re-attach's snapshot. */
const RESET = new Uint8Array([0x1b, 0x63]);

interface Attachment {
	terminalId: string;
	slot: number;
	onOutput: (bytes: Uint8Array) => void;
}

const lostError = (message: string): AppError => ({ kind: 'Disconnected', message });
/** What the client fails with once retrying cannot help. */
const refusedError = (message: string): AppError => ({ kind: 'Process', message });

/** For a send whose only expected failure is the connection dropping: the
 *  core's state for this client went with it, so there is nothing to undo. */
const unlessLost = (what: string) => (e: unknown) => {
	if (!isAppError(e) || e.kind !== 'Disconnected') console.error(`${what} failed`, e);
};

/** Endpoint errors no retry changes (F51): a host with no core, a host key the
 *  human has not trusted, a refused login. Retrying them would log in to the
 *  server every two seconds for as long as the tab is open. */
const FINAL_ENDPOINT_ERRORS = new Set<AppError['kind']>([
	'NotFound',
	'InvalidInput',
	'Conflict',
	'HostKey',
	'Unauthenticated',
]);

/** The methods that answer with a slot already attached for the caller. */
const SPAWNS = new Set(['terminal.spawn', 'shell.spawn', 'server.openShell']);

/** One connection to one core, kept alive: reconnects with backoff and puts
 *  every attached terminal back on the new socket. */
export function connectCore(
	endpoint: () => Promise<CoreEndpoint>,
	{ appVersion = 'unknown', openSocket = webSocket, phone = false }: ConnectOptions = {},
): CoreClient {
	const clientId = crypto.randomUUID();
	let ws: CoreSocket | undefined;
	let handshaken = false;
	/** Set when retrying cannot help (refused, another protocol): every request
	 *  fails with it from then on. */
	let failed: AppError | undefined;
	let refusals = 0;
	let closed = false;
	let backoff = BACKOFF_MIN_MS;
	let lastHeard = 0;
	let pinger: ReturnType<typeof setInterval> | undefined;
	let nextRequestId = 1;
	const pending = new Map<
		number,
		{ method: string; resolve: (v: unknown) => void; reject: (e: AppError) => void }
	>();
	/** Slots a spawn on this connection handed back, by terminal, until `attach`
	 *  takes them: no second round trip, so less output falls in the gap. */
	const spawned = new Map<string, number>();
	const listeners = new Map<string, Set<(payload: unknown) => void>>();
	const attachments = new Set<Attachment>();
	const bySlot = new Map<number, Attachment>();
	/** Bytes for a slot not bound yet: the core streams a slot from the moment
	 *  it hands it out, so its snapshot and output can come ahead of the response,
	 *  or of the `attach` that takes a spawned slot. */
	const early = new Map<number, Uint8Array[]>();
	/** Held slots that began with a snapshot: what they hold is one attach's
	 *  answer, so it is kept whole and not counted in `earlyBytes`. */
	const snapshots = new Set<number>();
	let earlyBytes = 0;
	/** Slots whose output is dropped, not held: detached until the core confirms,
	 *  or past `EARLY_MAX` until bound. */
	const unwanted = new Set<number>();
	/** `terminal.attach` requests on their way, attaches and re-attaches, by
	 *  terminal. */
	const attaching = new Map<string, number>();
	/** The slot a detach left attached for an attach of the same terminal still
	 *  on its way: given back if that attach fails. */
	const deferred = new Map<string, number>();
	const shown = new Set<string>();

	let status: CoreStatus = { state: 'connecting', since: Date.now() };
	const watchers = new Set<(s: CoreStatus) => void>();
	const setStatus = (state: CoreStatus['state'], next: { url?: string; error?: string } = {}) => {
		const { url = status.url, error = status.error } = next;
		if (state === status.state && url === status.url && error === status.error) return;
		status = { state, url, error, since: state === status.state ? status.since : Date.now() };
		for (const cb of watchers) cb(status);
	};

	// Requests wait here for a handshaken socket. A failed attempt rejects the
	// waiters rather than holding them across retries that may never succeed.
	let ready!: { promise: Promise<void>; resolve: () => void; reject: (e: AppError) => void };
	const newReady = () => {
		let resolve!: () => void;
		let reject!: (e: AppError) => void;
		const promise = new Promise<void>((res, rej) => {
			resolve = res;
			reject = rej;
		});
		// Nobody may be waiting when an attempt fails.
		promise.catch(() => undefined);
		ready = { promise, resolve, reject };
	};
	newReady();

	const sendJson = (msg: ClientMsg) => ws?.send(JSON.stringify(msg));

	const send = <T>(method: string, params: unknown): Promise<T> => {
		const requestId = nextRequestId++;
		return new Promise<T>((resolve, reject) => {
			pending.set(requestId, { method, resolve: (v) => resolve(v as T), reject });
			// `params` is required on the wire, so an absent one is `null`.
			sendJson({ type: 'request', requestId, method, params: params ?? null });
		});
	};

	const request = async <T>(method: string, params?: unknown): Promise<T> => {
		if (failed) throw failed;
		if (!handshaken) await ready.promise;
		return send<T>(method, params);
	};

	/** What was held for `slot`, no longer held. */
	const takeEarly = (slot: number): Uint8Array[] => {
		const held = early.get(slot) ?? [];
		early.delete(slot);
		if (!snapshots.delete(slot)) for (const bytes of held) earlyBytes -= bytes.length;
		return held;
	};

	const hold = (slot: number, bytes: Uint8Array) => {
		if (unwanted.has(slot)) return;
		const held = early.get(slot) ?? [];
		early.set(slot, held);
		held.push(bytes);
		if (snapshots.has(slot)) return;
		earlyBytes += bytes.length;
		if (earlyBytes <= EARLY_MAX) return;
		// The largest holds at least what just came, so dropping it is enough.
		let largest = slot;
		let size = 0;
		for (const [s, chunks] of early) {
			if (snapshots.has(s)) continue;
			const n = chunks.reduce((sum, b) => sum + b.length, 0);
			if (n > size) [largest, size] = [s, n];
		}
		takeEarly(largest);
		unwanted.add(largest);
		console.warn(
			`qursor-core: slot ${largest} had more output ahead of its attach than can be held; it is dropped`,
		);
	};

	const bind = (att: Attachment) => {
		deferred.delete(att.terminalId);
		bySlot.set(att.slot, att);
		unwanted.delete(att.slot);
		for (const bytes of takeEarly(att.slot)) att.onOutput(bytes);
	};

	const detachSlot = (slot: number) => {
		// Output the core sent before it reads the detach is no one's.
		takeEarly(slot);
		unwanted.add(slot);
		void send('terminal.detach', { slot }).then(
			() => unwanted.delete(slot),
			unlessLost('terminal.detach'),
		);
	};

	const attachStarted = (terminalId: string) =>
		attaching.set(terminalId, (attaching.get(terminalId) ?? 0) + 1);

	const attachEnded = (terminalId: string) => {
		const left = (attaching.get(terminalId) as number) - 1;
		if (left) attaching.set(terminalId, left);
		else attaching.delete(terminalId);
	};

	/** Give `slot` back, unless another pane of the terminal holds it or is
	 *  getting it: the core has one slot per terminal on a connection. */
	const release = (terminalId: string, slot: number) => {
		if (attaching.has(terminalId)) return void deferred.set(terminalId, slot);
		deferred.delete(terminalId);
		if (![...attachments].some((a) => a.terminalId === terminalId)) detachSlot(slot);
	};

	/** An attach that failed on a live connection: a slot a detach left for it
	 *  is no one's now. */
	const attachFailed = (terminalId: string) => {
		const slot = deferred.get(terminalId);
		if (slot !== undefined) release(terminalId, slot);
	};

	/** `snapshot` for the first pane of each terminal only: the core refuses a
	 *  second one on a slot it already streams. */
	const reattach = (att: Attachment, snapshot: boolean): Promise<void> => {
		attachStarted(att.terminalId);
		return send<{ slot: number }>('terminal.attach', {
			terminalId: att.terminalId,
			snapshot: snapshot || undefined,
		}).then(
			({ slot }) => {
				attachEnded(att.terminalId);
				// Detached while the answer was on its way: give the slot back, or,
				// when it brought the snapshot, to another pane of the terminal, which
				// must have the snapshot and its reset or it shows the history twice.
				const heir = attachments.has(att)
					? att
					: snapshot
						? [...attachments].find((a) => a.terminalId === att.terminalId)
						: undefined;
				if (!heir) return release(att.terminalId, slot);
				heir.slot = slot;
				// The snapshot is drawn for an empty terminal; this one still shows
				// the screen from before the drop, so it is reset first, in order
				// with what is held for the slot.
				if (snapshot) heir.onOutput(RESET);
				bind(heir);
			},
			(e: unknown) => {
				attachEnded(att.terminalId);
				// Lost again: the next handshake re-attaches it.
				if (isAppError(e) && e.kind === 'Disconnected') return;
				// The terminal ended while we were away: nothing left to stream.
				if (isAppError(e) && e.kind === 'NotFound') attachments.delete(att);
				else console.error('terminal.attach (re-attach) failed', e);
				attachFailed(att.terminalId);
			},
		);
	};

	const onServerInfo = (version: number) => {
		if (!phone && version !== PROTOCOL_VERSION) {
			return fail(
				ws,
				refusedError(`the core speaks protocol ${version}; this window speaks ${PROTOCOL_VERSION}`),
			);
		}
		handshaken = true;
		setStatus('connected');
		refusals = 0;
		backoff = BACKOFF_MIN_MS;
		pinger = setInterval(() => {
			if (Date.now() - lastHeard >= SILENCE_MS) lost(ws, 'the core stopped answering');
			else sendJson({ type: 'ping' });
		}, PING_MS);
		// One at a time: each snapshot is queued whole on the core, and several at
		// once could pass what it queues for a client and drop this connection.
		const sock = ws;
		const seen = new Set<string>();
		void [...attachments].reduce<Promise<void>>(
			(prev, att) =>
				prev.then(() => {
					if (ws !== sock || !attachments.has(att)) return;
					// Decided at send time: a new pane's attach may have reached the core
					// first, and a snapshot on a slot it streams is refused.
					const streaming =
						attaching.has(att.terminalId) ||
						[...bySlot.values()].some((a) => a.terminalId === att.terminalId);
					const snapshot = !seen.has(att.terminalId) && !streaming;
					seen.add(att.terminalId);
					return reattach(att, snapshot);
				}),
			Promise.resolve(),
		);
		for (const terminalId of phone ? [] : shown) {
			void send('terminal.visibility', { terminalId, visible: true }).catch(
				unlessLost('terminal.visibility'),
			);
		}
		ready.resolve();
	};

	const onText = (msg: ServerMsg) => {
		switch (msg.type) {
			case 'server_info':
				return phone ? undefined : onServerInfo(msg.protocolVersion);
			// The path the phone opened names the protocol: `/locus/1`.
			case 'ready':
				return phone ? onServerInfo(PROTOCOL_VERSION) : undefined;
			case 'pong':
				return;
			case 'response':
			case 'rpc_error': {
				const call = pending.get(msg.requestId);
				pending.delete(msg.requestId);
				if (msg.type === 'rpc_error') return call?.reject(msg.error);
				if (call && SPAWNS.has(call.method)) {
					const { id, slot } = msg.result as { id: string; slot: number };
					spawned.set(id, slot);
				}
				call?.resolve(msg.result);
				return;
			}
			case 'event':
				for (const cb of listeners.get(msg.event) ?? []) cb(msg.payload);
		}
	};

	/** Drop this socket and everything that lived on it; false if it is not
	 *  the current one. */
	const teardown = (sock: CoreSocket | undefined, error: AppError): boolean => {
		if (!sock || sock !== ws) return false;
		sock.close();
		ws = undefined;
		handshaken = false;
		clearInterval(pinger);
		// Slots are per connection and the next one numbers from 1 again: an old
		// number may name another terminal there, so nothing may use it.
		bySlot.clear();
		spawned.clear();
		early.clear();
		snapshots.clear();
		earlyBytes = 0;
		unwanted.clear();
		deferred.clear();
		for (const att of attachments) att.slot = 0;
		for (const call of pending.values()) call.reject(error);
		pending.clear();
		return true;
	};

	/** Drop this socket and try again. Also what liveness does: a dead TCP
	 *  connection may take minutes to report its own close. */
	const lost = (sock: CoreSocket | undefined, why: string) => {
		if (teardown(sock, lostError(why))) retry(why);
	};

	/** Drop this socket and stop: no retry would succeed. */
	const fail = (sock: CoreSocket | undefined, error: AppError) => {
		if (teardown(sock, error)) stop(error);
	};

	const stop = (error: AppError) => {
		failed = error;
		setStatus('failed', { error: error.message });
		console.error(`qursor-core: ${error.message}`);
		ready.reject(error);
	};

	/** Closed after it opened, before any `server_info`: the core turned us away. */
	const refused = (sock: CoreSocket) => {
		refusals += 1;
		if (refusals < MAX_REFUSALS) return lost(sock, 'the core closed the connection at hello');
		fail(
			sock,
			refusedError('the core refused this window: its secret is not the one it was given'),
		);
	};

	const retry = (why: string) => {
		setStatus('connecting', { error: why });
		ready.reject(lostError(why));
		newReady();
		setTimeout(open, backoff);
		backoff = Math.min(backoff * 2, BACKOFF_MAX_MS);
	};

	async function open() {
		if (closed) return;
		let ep: CoreEndpoint;
		try {
			ep = await endpoint();
		} catch (e) {
			if (closed) return;
			if (isAppError(e) && FINAL_ENDPOINT_ERRORS.has(e.kind)) {
				// The fingerprint alone says nothing here: no prompt can be shown for it.
				return stop(
					e.kind === 'HostKey'
						? {
								kind: 'HostKey',
								message: `the server's host key ${e.message} is not trusted yet: open an SSH tab once to trust it`,
							}
						: e,
				);
			}
			return retry(`the core is not reachable: ${formatError(e)}`);
		}
		if (closed) return;
		setStatus(status.state, { url: ep.url });
		let opened = false;
		let sock: CoreSocket | undefined;
		// An event from inside `openSocket` waits until it returned, in order.
		const after =
			<A extends unknown[]>(fn: (...a: A) => void) =>
			(...a: A) =>
				sock ? fn(...a) : queueMicrotask(() => fn(...a));
		const dropped = (why: string) => {
			// A late close of an old socket is not this one's refusal.
			if (!sock || sock !== ws) return;
			// A phone signed in inside its transport: no secret to be wrong.
			if (opened && !handshaken && !phone) refused(sock);
			else lost(sock, why);
		};
		try {
			sock = openSocket(ep, {
				open: after(() => {
					if (sock !== ws) return;
					opened = true;
					if (phone) return;
					sendJson({
						type: 'hello',
						secret: ep.secret,
						clientId,
						clientType: 'renderer',
						protocolVersion: PROTOCOL_VERSION,
						appVersion,
						// A slow window gets a fresh screen, not a closed socket (ADR-0147).
						capabilities: ['catchUp'],
					});
				}),
				message: after((data: string | ArrayBuffer) => {
					if (sock !== ws) return;
					lastHeard = Date.now();
					if (typeof data === 'string') return onText(JSON.parse(data) as ServerMsg);
					// The view goes straight to xterm: no copy, no base64 (§4).
					const frame = decodeFrame(data);
					// The snapshot's bytes are output like any other: an xterm that has never
					// had a byte asks for one, and a re-attach resets its xterm first. Its begin, first on a slot not bound
					// yet, only marks what is held from then on as one attach's answer.
					const fresh =
						!bySlot.has(frame.slot) && !early.has(frame.slot) && !unwanted.has(frame.slot);
					if (frame.op === Op.SnapshotBegin && fresh) snapshots.add(frame.slot);
					// On a slot already streaming, a snapshot is the core catching a slow
					// client up (ADR-0147): the old screen goes first.
					else if (frame.op === Op.SnapshotBegin) {
						const att = bySlot.get(frame.slot);
						if (att) att.onOutput(RESET);
						else if (early.has(frame.slot)) {
							// Not bound yet: what is held is superseded, and the snapshot is
							// held whole, as an attach's is.
							takeEarly(frame.slot);
							snapshots.add(frame.slot);
							hold(frame.slot, RESET);
						}
					}
					if (frame.op === Op.Output || frame.op === Op.SnapshotData) {
						const att = bySlot.get(frame.slot);
						if (att) att.onOutput(frame.payload);
						else hold(frame.slot, frame.payload);
					}
				}),
				// A browser may report a refusal as an error before the close.
				closed: after(() => dropped('the connection to the core closed')),
				error: after(() => dropped('the connection to the core failed')),
			});
		} catch (e) {
			return retry(`could not open a connection to the core: ${formatError(e)}`);
		}
		ws = sock;
	}

	void open();

	return {
		status: () => status,
		onStatus(cb) {
			watchers.add(cb);
			return () => watchers.delete(cb);
		},
		request,
		on(event, cb) {
			const fn = (payload: unknown) => cb(payload as Payload<typeof event>);
			const set = listeners.get(event) ?? new Set();
			set.add(fn);
			listeners.set(event, set);
			return () => set.delete(fn);
		},
		async attach(terminalId, onOutput, opts) {
			let slot = spawned.get(terminalId);
			spawned.delete(terminalId);
			if (slot === undefined) {
				// Held already, or about to be — a pooled xterm rebuilt by HMR, or a
				// dispose racing its attach: the core refuses a snapshot on a slot it
				// streams, and plain attach moves the stream over, as it always did.
				const held =
					attaching.has(terminalId) || [...attachments].some((a) => a.terminalId === terminalId);
				attachStarted(terminalId);
				try {
					({ slot } = await request<{ slot: number }>('terminal.attach', {
						terminalId,
						snapshot: held ? undefined : opts?.snapshot,
					}));
				} catch (e) {
					attachEnded(terminalId);
					// Lost: the teardown dropped every slot of that connection.
					if (!isAppError(e) || e.kind !== 'Disconnected') attachFailed(terminalId);
					throw e;
				}
				attachEnded(terminalId);
			}
			const att: Attachment = { terminalId, slot, onOutput };
			attachments.add(att);
			bind(att);
			return {
				get slot() {
					return att.slot;
				},
				detach() {
					attachments.delete(att);
					// Not bound: a re-attach on its way gives its slot back itself.
					if (bySlot.get(att.slot) !== att) return;
					bySlot.delete(att.slot);
					// Another pane already on the slot keeps it streaming.
					const other = [...attachments].find(
						(a) => a.terminalId === att.terminalId && a.slot === att.slot,
					);
					if (other) return void bySlot.set(att.slot, other);
					release(att.terminalId, att.slot);
				},
			};
		},
		// Input for a slot this connection has not attached (no socket, or a
		// re-attach still on its way) is dropped, never replayed: a keystroke sent
		// twice, or to another terminal, is worse than one lost.
		write(slot, bytes) {
			if (handshaken && bySlot.has(slot)) ws?.send(encodeFrame(Op.Input, slot, bytes));
		},
		resize(slot, cols, rows) {
			if (handshaken && bySlot.has(slot)) ws?.send(encodeResize(slot, cols, rows));
		},
		setVisible(terminalId, visible) {
			if (visible === shown.has(terminalId)) return;
			if (visible) shown.add(terminalId);
			else shown.delete(terminalId);
			// Not connected: `onServerInfo` sends every shown terminal.
			if (handshaken && !phone) {
				void send('terminal.visibility', { terminalId, visible }).catch(
					unlessLost('terminal.visibility'),
				);
			}
		},
		close() {
			if (closed) return;
			closed = true;
			const error = refusedError('the connection to this core was closed');
			teardown(ws, error);
			stop(error);
		},
	};
}
