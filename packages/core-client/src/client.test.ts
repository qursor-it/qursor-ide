import type { AppError, ClientMsg, ServerMsg } from '@factorai/types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectCore, type SocketEvents } from './client';
import { encodeFrame, Op } from './frames';

/** Just enough of a browser WebSocket for the client: handlers, `send`,
 *  `close`, and the test's side of the wire. */
class FakeWebSocket {
	static all: FakeWebSocket[] = [];
	binaryType = 'blob';
	sent: Array<string | Uint8Array> = [];
	closed = false;
	onopen: (() => void) | null = null;
	onmessage: ((e: { data: unknown }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;

	constructor(readonly url: string) {
		FakeWebSocket.all.push(this);
	}
	send(data: string | Uint8Array) {
		this.sent.push(data);
	}
	close() {
		this.closed = true;
	}

	receive(msg: ServerMsg) {
		this.onmessage?.({ data: JSON.stringify(msg) });
	}
	receiveBinary(bytes: Uint8Array) {
		this.onmessage?.({ data: bytes.slice().buffer });
	}
	json(): ClientMsg[] {
		return this.sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d) as ClientMsg);
	}
	binary(): Uint8Array[] {
		return this.sent.filter((d) => typeof d !== 'string');
	}
	/** Answer the last request for `method`. */
	answer(method: string, result: unknown) {
		const req = this.json()
			.filter((m) => m.type === 'request' && m.method === method)
			.pop();
		if (req?.type !== 'request') throw new Error(`no ${method} request was sent`);
		this.receive({ type: 'response', requestId: req.requestId, result });
	}
	/** Fail the last request for `method`. */
	fail(method: string, error: AppError) {
		const req = this.json()
			.filter((m) => m.type === 'request' && m.method === method)
			.pop();
		if (req?.type !== 'request') throw new Error(`no ${method} request was sent`);
		this.receive({ type: 'rpc_error', requestId: req.requestId, error });
	}
	requests(method: string) {
		return this.json().filter(
			(m): m is Extract<ClientMsg, { type: 'request' }> =>
				m.type === 'request' && m.method === method,
		);
	}
}

const SERVER_INFO: ServerMsg = {
	type: 'server_info',
	hostId: 'host-1',
	version: '0.0.0',
	protocolVersion: 1,
	features: [],
};

const RESET = new Uint8Array([0x1b, 0x63]);
const flush = () => vi.advanceTimersByTimeAsync(0);
const latest = () => FakeWebSocket.all[FakeWebSocket.all.length - 1];

async function connected() {
	const client = connectCore(async () => ({
		url: 'ws://127.0.0.1:1',
		secret: 's3cret',
		hostId: 'h',
	}));
	await flush();
	const ws = latest();
	ws.onopen?.();
	ws.receive(SERVER_INFO);
	await flush();
	return { client, ws };
}

async function attach(
	client: ReturnType<typeof connectCore>,
	ws: FakeWebSocket,
	terminalId: string,
	slot: number,
) {
	const out: Uint8Array[] = [];
	const pending = client.attach(terminalId, (bytes) => out.push(bytes.slice()));
	await flush();
	ws.answer('terminal.attach', { slot });
	const handle = await pending;
	return { handle, out };
}

/** Close `ws`, let the client dial again, and finish the handshake. */
async function reconnect(ws: FakeWebSocket) {
	ws.onclose?.();
	await vi.advanceTimersByTimeAsync(2_000);
	const next = latest();
	next.onopen?.();
	next.receive(SERVER_INFO);
	await flush();
	return next;
}

beforeEach(() => {
	vi.useFakeTimers();
	FakeWebSocket.all = [];
	vi.stubGlobal('WebSocket', FakeWebSocket);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe('core client', () => {
	it('sends_hello_first', async () => {
		connectCore(async () => ({ url: 'ws://127.0.0.1:1', secret: 's3cret', hostId: 'h' }));
		await flush();
		const ws = latest();
		expect(ws.url).toBe('ws://127.0.0.1:1');
		expect(ws.binaryType).toBe('arraybuffer');
		ws.onopen?.();
		expect(ws.json()[0]).toMatchObject({
			type: 'hello',
			secret: 's3cret',
			clientType: 'renderer',
			protocolVersion: 1,
		});
		expect(ws.sent).toHaveLength(1);
	});

	it('routes_output_by_slot', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't2', 2);
		ws.receiveBinary(encodeFrame(Op.Output, 2, new Uint8Array([104, 105])));
		expect(one.out).toEqual([]);
		expect(two.out).toEqual([new Uint8Array([104, 105])]);
	});

	it('reattaches_after_reconnect', async () => {
		const { client, ws } = await connected();
		const { handle, out } = await attach(client, ws, 't1', 1);
		ws.onclose?.();
		await vi.advanceTimersByTimeAsync(100);
		const next = latest();
		expect(next).not.toBe(ws);
		next.onopen?.();
		expect(next.json()[0]).toMatchObject({ type: 'hello', secret: 's3cret' });
		next.receive(SERVER_INFO);
		await flush();
		expect(next.json()[1]).toMatchObject({
			type: 'request',
			method: 'terminal.attach',
			params: { terminalId: 't1', snapshot: true },
		});
		next.answer('terminal.attach', { slot: 7 });
		await flush();
		expect(handle.slot).toBe(7);
		next.receiveBinary(encodeFrame(Op.Output, 7, new Uint8Array([1, 2, 3])));
		expect(out).toEqual([RESET, new Uint8Array([1, 2, 3])]);
	});

	it('fails_in_flight_requests_on_close', async () => {
		const { client, ws } = await connected();
		const pending = client.request('core.counts');
		await flush();
		ws.onclose?.();
		await expect(pending).rejects.toMatchObject({ kind: 'Disconnected' });
	});

	it('no_duplicate_input_after_reconnect', async () => {
		const { client, ws } = await connected();
		const { handle } = await attach(client, ws, 't1', 1);
		ws.onclose?.();
		await vi.advanceTimersByTimeAsync(100);
		const next = latest();
		next.onopen?.();
		next.receive(SERVER_INFO);
		await flush();
		next.answer('terminal.attach', { slot: 4 });
		await flush();
		client.write(handle.slot, new TextEncoder().encode('ls\r'));
		expect(ws.binary()).toEqual([]);
		expect(next.binary()).toEqual([encodeFrame(Op.Input, 4, new TextEncoder().encode('ls\r'))]);
	});

	it('liveness_closes_after_two_silent_windows', async () => {
		const { ws } = await connected();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ws.json().pop()).toEqual({ type: 'ping' });
		expect(ws.closed).toBe(false);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ws.closed).toBe(true);
	});

	it('a_pong_keeps_the_socket_alive', async () => {
		const { ws } = await connected();
		await vi.advanceTimersByTimeAsync(10_000);
		ws.receive({ type: 'pong' });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(ws.closed).toBe(false);
	});
	it('no_input_on_a_stale_slot_before_reattach', async () => {
		const { client, ws } = await connected();
		const { handle } = await attach(client, ws, 't1', 1);
		const next = await reconnect(ws);
		// The re-attach has not been answered: slot 1 may be another terminal here.
		client.write(handle.slot, new Uint8Array([1]));
		client.write(1, new Uint8Array([1]));
		client.resize(1, 80, 24);
		expect(next.binary()).toEqual([]);
	});

	it('reattach_lost_again_keeps_the_terminal', async () => {
		const { client, ws } = await connected();
		const { handle, out } = await attach(client, ws, 't1', 1);
		const second = await reconnect(ws);
		expect(second.requests('terminal.attach')).toHaveLength(1);
		const third = await reconnect(second);
		expect(third.requests('terminal.attach')).toHaveLength(1);
		third.answer('terminal.attach', { slot: 2 });
		await flush();
		expect(handle.slot).toBe(2);
		third.receiveBinary(encodeFrame(Op.Output, 2, new Uint8Array([9])));
		expect(out).toEqual([RESET, new Uint8Array([9])]);
	});

	it('reattach_not_found_drops_the_terminal', async () => {
		const { client, ws } = await connected();
		await attach(client, ws, 't1', 1);
		const second = await reconnect(ws);
		second.fail('terminal.attach', { kind: 'NotFound', message: 'terminal t1' });
		await flush();
		const third = await reconnect(second);
		expect(third.requests('terminal.attach')).toEqual([]);
	});

	it('detach_during_reattach_frees_the_new_slot', async () => {
		const { client, ws } = await connected();
		const { handle } = await attach(client, ws, 't1', 1);
		const next = await reconnect(ws);
		handle.detach();
		next.answer('terminal.attach', { slot: 9 });
		await flush();
		expect(next.requests('terminal.detach')).toMatchObject([{ params: { slot: 9 } }]);
	});

	it('attach_uses_the_slot_a_spawn_returned', async () => {
		const { client, ws } = await connected();
		const spawn = client.request<{ id: string }>('terminal.spawn', { sessionId: 's' });
		await flush();
		ws.answer('terminal.spawn', { id: 't9', agent: null, slot: 3 });
		await spawn;
		const out: Uint8Array[] = [];
		// A spawned terminal's screen is all in its output: no snapshot to ask for.
		const handle = await client.attach('t9', (b) => out.push(b.slice()), { snapshot: true });
		expect(ws.requests('terminal.attach')).toEqual([]);
		expect(handle.slot).toBe(3);
		ws.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([7])));
		expect(out).toEqual([new Uint8Array([7])]);
	});

	it('adopted_terminal_attaches_with_snapshot_and_writes_it_first', async () => {
		const { client, ws } = await connected();
		const out: Uint8Array[] = [];
		const pending = client.attach('t1', (b) => out.push(b.slice()), { snapshot: true });
		await flush();
		expect(ws.requests('terminal.attach')).toMatchObject([
			{ params: { terminalId: 't1', snapshot: true } },
		]);
		// As the core sends it: the snapshot and early output, then the response.
		ws.receiveBinary(encodeFrame(Op.SnapshotBegin, 5, new Uint8Array()));
		ws.receiveBinary(encodeFrame(Op.SnapshotData, 5, new Uint8Array([1, 2])));
		ws.receiveBinary(encodeFrame(Op.SnapshotData, 5, new Uint8Array([3])));
		ws.receiveBinary(encodeFrame(Op.SnapshotEnd, 5, new Uint8Array()));
		ws.receiveBinary(encodeFrame(Op.Output, 5, new Uint8Array([4])));
		ws.answer('terminal.attach', { slot: 5 });
		const handle = await pending;
		ws.receiveBinary(encodeFrame(Op.Output, 5, new Uint8Array([5])));
		expect(handle.slot).toBe(5);
		expect(out).toEqual([[1, 2], [3], [4], [5]].map((b) => new Uint8Array(b)));
	});

	it('output_ahead_of_a_spawn_response_reaches_the_attach', async () => {
		const { client, ws } = await connected();
		const spawn = client.request<{ id: string }>('terminal.spawn', { sessionId: 's' });
		await flush();
		ws.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([1])));
		ws.answer('terminal.spawn', { id: 't9', agent: null, slot: 3 });
		await spawn;
		ws.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([2])));
		const out: Uint8Array[] = [];
		await client.attach('t9', (b) => out.push(b.slice()));
		ws.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([3])));
		expect(out).toEqual([[1], [2], [3]].map((b) => new Uint8Array(b)));
	});

	it('output_ahead_of_a_plain_attach_or_reattach_response_is_kept', async () => {
		const { client, ws } = await connected();
		const out: Uint8Array[] = [];
		const pending = client.attach('t1', (b) => out.push(b.slice()));
		await flush();
		ws.receiveBinary(encodeFrame(Op.Output, 2, new Uint8Array([1])));
		ws.answer('terminal.attach', { slot: 2 });
		await pending;
		const next = await reconnect(ws);
		next.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([2])));
		next.answer('terminal.attach', { slot: 1 });
		await flush();
		expect(out).toEqual([new Uint8Array([1]), RESET, new Uint8Array([2])]);
	});

	it('held_output_does_not_outlive_its_connection', async () => {
		const { client, ws } = await connected();
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([1])));
		const next = await reconnect(ws);
		const out: Uint8Array[] = [];
		const pending = client.attach('t1', (b) => out.push(b.slice()));
		await flush();
		next.answer('terminal.attach', { slot: 1 });
		await pending;
		expect(out).toEqual([]);
	});

	it('held_output_past_the_cap_drops_that_slot_and_warns_once', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { client, ws } = await connected();
		const half = new Uint8Array(600 * 1024);
		ws.receiveBinary(encodeFrame(Op.Output, 1, half));
		ws.receiveBinary(encodeFrame(Op.Output, 1, half));
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([1])));
		expect(warn).toHaveBeenCalledTimes(1);
		// The cap is free again for another slot.
		ws.receiveBinary(encodeFrame(Op.Output, 2, half));
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't2', 2);
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([2])));
		expect(one.out).toEqual([new Uint8Array([2])]);
		expect(two.out).toEqual([half]);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it('held_output_past_the_cap_drops_the_largest_slot', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { client, ws } = await connected();
		const big = new Uint8Array(900 * 1024);
		const small = new Uint8Array(200 * 1024);
		ws.receiveBinary(encodeFrame(Op.Output, 1, big));
		ws.receiveBinary(encodeFrame(Op.Output, 2, small));
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't2', 2);
		expect(one.out).toEqual([]);
		expect(two.out).toEqual([small]);
		expect(warn).toHaveBeenCalledTimes(1);
		warn.mockRestore();
	});

	it('output_after_a_detach_is_not_held', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { client, ws } = await connected();
		const { handle } = await attach(client, ws, 't1', 1);
		handle.detach();
		// Sent before the core read the detach: if it were held, it would eat the cap.
		const half = new Uint8Array(600 * 1024);
		ws.receiveBinary(encodeFrame(Op.Output, 1, half));
		ws.receiveBinary(encodeFrame(Op.Output, 2, half));
		const two = await attach(client, ws, 't2', 2);
		expect(two.out).toEqual([half]);
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it('a_snapshot_past_the_cap_ahead_of_its_attach_response_arrives_whole', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
		const { client, ws } = await connected();
		// Two panes reopened at once, each with a 2 MiB screen (the core caps at 4 MiB).
		const chunks = (fill: number) =>
			Array.from({ length: 32 }, (_, i) => new Uint8Array(64 * 1024).fill(fill + i));
		const panes = [
			{ terminalId: 't1', slot: 1, snapshot: chunks(0) },
			{ terminalId: 't2', slot: 2, snapshot: chunks(100) },
		].map((p) => {
			const out: Uint8Array[] = [];
			const pending = client.attach(p.terminalId, (b) => out.push(b.slice()), { snapshot: true });
			return { ...p, out, pending };
		});
		await flush();
		for (const p of panes)
			ws.receiveBinary(encodeFrame(Op.SnapshotBegin, p.slot, new Uint8Array()));
		for (let i = 0; i < 32; i++) {
			for (const p of panes) ws.receiveBinary(encodeFrame(Op.SnapshotData, p.slot, p.snapshot[i]));
		}
		for (const p of panes) {
			ws.receiveBinary(encodeFrame(Op.SnapshotEnd, p.slot, new Uint8Array()));
			ws.receiveBinary(encodeFrame(Op.Output, p.slot, new Uint8Array([p.slot])));
		}
		const requests = ws.requests('terminal.attach');
		for (const [i, p] of panes.entries()) {
			ws.receive({ type: 'response', requestId: requests[i].requestId, result: { slot: p.slot } });
			await p.pending;
			// Compared as one buffer: a deep compare of 2 MiB takes seconds.
			const want = Buffer.concat([...p.snapshot, new Uint8Array([p.slot])]);
			expect(Buffer.concat(p.out).equals(want)).toBe(true);
		}
		expect(warn).not.toHaveBeenCalled();
		warn.mockRestore();
	});

	it('a_reattach_resets_the_screen_then_draws_the_snapshot_then_output', async () => {
		const { client, ws } = await connected();
		const { out } = await attach(client, ws, 't1', 1);
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([1])));
		const next = await reconnect(ws);
		expect(next.requests('terminal.attach')).toMatchObject([
			{ params: { terminalId: 't1', snapshot: true } },
		]);
		next.receiveBinary(encodeFrame(Op.SnapshotBegin, 2, new Uint8Array()));
		next.receiveBinary(encodeFrame(Op.SnapshotData, 2, new Uint8Array([2])));
		next.receiveBinary(encodeFrame(Op.SnapshotEnd, 2, new Uint8Array()));
		next.receiveBinary(encodeFrame(Op.Output, 2, new Uint8Array([3])));
		next.answer('terminal.attach', { slot: 2 });
		await flush();
		next.receiveBinary(encodeFrame(Op.Output, 2, new Uint8Array([4])));
		expect(out).toEqual([[1], [0x1b, 0x63], [2], [3], [4]].map((b) => new Uint8Array(b)));
	});

	it('a_catch_up_snapshot_on_a_streaming_slot_resets_the_screen_first', async () => {
		const { client, ws } = await connected();
		const { out } = await attach(client, ws, 't1', 1);
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([1])));
		ws.receiveBinary(encodeFrame(Op.SnapshotBegin, 1, new Uint8Array()));
		ws.receiveBinary(encodeFrame(Op.SnapshotData, 1, new Uint8Array([2])));
		ws.receiveBinary(encodeFrame(Op.SnapshotEnd, 1, new Uint8Array()));
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([3])));
		expect(out).toEqual([[1], [0x1b, 0x63], [2], [3]].map((b) => new Uint8Array(b)));
		expect(ws.json()[0]).toMatchObject({ type: 'hello', capabilities: ['catchUp'] });
	});

	it('a_catch_up_on_a_slot_not_bound_yet_replaces_what_was_held', async () => {
		const { client, ws } = await connected();
		const out: Uint8Array[] = [];
		const pending = client.attach('t1', (b) => out.push(b.slice()), { snapshot: true });
		ws.receiveBinary(encodeFrame(Op.SnapshotBegin, 3, new Uint8Array()));
		ws.receiveBinary(encodeFrame(Op.SnapshotData, 3, new Uint8Array([1])));
		ws.receiveBinary(encodeFrame(Op.SnapshotEnd, 3, new Uint8Array()));
		ws.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([2])));
		// Caught up before the attach answer: a screen larger than the early cap.
		ws.receiveBinary(encodeFrame(Op.SnapshotBegin, 3, new Uint8Array()));
		for (let i = 0; i < 32; i++) {
			ws.receiveBinary(encodeFrame(Op.SnapshotData, 3, new Uint8Array(64 << 10)));
		}
		ws.receiveBinary(encodeFrame(Op.SnapshotEnd, 3, new Uint8Array()));
		ws.answer('terminal.attach', { slot: 3 });
		await pending;
		expect(out[0]).toEqual(new Uint8Array([0x1b, 0x63]));
		expect(out.slice(1).reduce((n, b) => n + b.length, 0)).toBe(2 << 20);
	});

	it('reattaches_run_one_at_a_time_and_snapshot_each_terminal_once', async () => {
		const { client, ws } = await connected();
		await attach(client, ws, 't1', 1);
		await attach(client, ws, 't1', 1);
		await attach(client, ws, 't2', 2);
		const next = await reconnect(ws);
		const params = () => next.requests('terminal.attach').map((r) => r.params);
		expect(params()).toEqual([{ terminalId: 't1', snapshot: true }]);
		next.answer('terminal.attach', { slot: 1 });
		await flush();
		expect(params()).toHaveLength(2);
		expect(params()[1]).toEqual({ terminalId: 't1' });
		next.answer('terminal.attach', { slot: 1 });
		await flush();
		next.fail('terminal.attach', { kind: 'NotFound', message: 'gone' });
		await flush();
		expect(params()).toHaveLength(3);
		expect(params()[2]).toEqual({ terminalId: 't2', snapshot: true });
	});

	it('a_reattach_does_not_ask_a_snapshot_of_a_terminal_a_new_pane_is_attaching', async () => {
		const { client, ws } = await connected();
		await attach(client, ws, 't1', 1);
		await attach(client, ws, 't2', 2);
		const next = await reconnect(ws);
		// A new pane of t2 asks while t1's re-attach is still on its way.
		void client.attach('t2', () => undefined, { snapshot: true });
		await flush();
		const params = () => next.requests('terminal.attach').map((r) => r.params);
		expect(params()).toEqual([{ terminalId: 't1', snapshot: true }, { terminalId: 't2' }]);
		next.answer('terminal.attach', { slot: 2 });
		const [first] = next.requests('terminal.attach');
		next.receive({ type: 'response', requestId: first.requestId, result: { slot: 1 } });
		await flush();
		expect(params()[2]).toEqual({ terminalId: 't2' });
	});

	it('a_snapshot_whose_pane_left_goes_to_the_other_pane_with_its_reset', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't1', 1);
		const next = await reconnect(ws);
		one.handle.detach();
		next.receiveBinary(encodeFrame(Op.SnapshotBegin, 3, new Uint8Array()));
		next.receiveBinary(encodeFrame(Op.SnapshotData, 3, new Uint8Array([7])));
		next.receiveBinary(encodeFrame(Op.SnapshotEnd, 3, new Uint8Array()));
		next.answer('terminal.attach', { slot: 3 });
		await flush();
		expect(two.handle.slot).toBe(3);
		expect(two.out).toEqual([RESET, new Uint8Array([7])]);
		expect(next.requests('terminal.detach')).toEqual([]);
	});

	it('a_drop_during_the_reattaches_stops_the_old_chain', async () => {
		const { client, ws } = await connected();
		await attach(client, ws, 't1', 1);
		await attach(client, ws, 't2', 2);
		const second = await reconnect(ws);
		expect(second.requests('terminal.attach')).toHaveLength(1);
		const third = await reconnect(second);
		await flush();
		expect(second.requests('terminal.attach')).toHaveLength(1);
		expect(third.requests('terminal.attach')).toHaveLength(1);
	});

	it('a_second_attach_on_one_connection_moves_the_stream_without_a_snapshot', async () => {
		const { client, ws } = await connected();
		const first: Uint8Array[] = [];
		const one = client.attach('t1', (b) => first.push(b.slice()), { snapshot: true });
		await flush();
		// A new pooled xterm (after HMR, or a dispose racing its attach) asks
		// while this client still holds `t1`: the core would refuse a snapshot.
		const second: Uint8Array[] = [];
		const two = client.attach('t1', (b) => second.push(b.slice()), { snapshot: true });
		await flush();
		const [req1, req2] = ws.requests('terminal.attach');
		expect(req1).toMatchObject({ params: { snapshot: true } });
		expect(req2).not.toHaveProperty('params.snapshot');
		ws.receive({ type: 'response', requestId: req1.requestId, result: { slot: 1 } });
		ws.receive({ type: 'response', requestId: req2.requestId, result: { slot: 1 } });
		await one;
		await two;
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([8])));
		expect(first).toEqual([]);
		expect(second).toEqual([new Uint8Array([8])]);
		// Once attached, a third asks for no snapshot either.
		void client.attach('t1', () => undefined, { snapshot: true });
		await flush();
		expect(ws.requests('terminal.attach')[2]).not.toHaveProperty('params.snapshot');
	});

	it('a_dispose_racing_its_attach_leaves_the_slot_to_the_next_attach', async () => {
		const { client, ws } = await connected();
		const one = client.attach('t1', () => undefined, { snapshot: true });
		await flush();
		const second: Uint8Array[] = [];
		const two = client.attach('t1', (b) => second.push(b.slice()));
		await flush();
		const [req1, req2] = ws.requests('terminal.attach');
		ws.receive({ type: 'response', requestId: req1.requestId, result: { slot: 1 } });
		// The first pane was disposed while its attach was on its way.
		(await one).detach();
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([1])));
		ws.receive({ type: 'response', requestId: req2.requestId, result: { slot: 1 } });
		await two;
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([2])));
		expect(ws.requests('terminal.detach')).toEqual([]);
		expect(second).toEqual([[1], [2]].map((b) => new Uint8Array(b)));
	});

	it('a_detach_leaves_the_slot_to_another_attachment_of_the_terminal', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't1', 1);
		two.handle.detach();
		ws.receiveBinary(encodeFrame(Op.Output, 1, new Uint8Array([1])));
		expect(ws.requests('terminal.detach')).toEqual([]);
		expect(one.out).toEqual([new Uint8Array([1])]);
		one.handle.detach();
		expect(ws.requests('terminal.detach')).toMatchObject([{ params: { slot: 1 } }]);
	});

	it('a_pane_disposed_during_its_reattach_leaves_the_slot_to_the_other_pane', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't1', 1);
		const next = await reconnect(ws);
		const [req1] = next.requests('terminal.attach');
		one.handle.detach();
		next.receive({ type: 'response', requestId: req1.requestId, result: { slot: 3 } });
		await flush();
		next.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([1])));
		// One at a time: the other pane's re-attach goes once the first is answered.
		const req2 = next.requests('terminal.attach')[1];
		next.receive({ type: 'response', requestId: req2.requestId, result: { slot: 3 } });
		await flush();
		next.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([2])));
		expect(next.requests('terminal.detach')).toEqual([]);
		expect(two.handle.slot).toBe(3);
		// The first pane's re-attach brought the snapshot: the other pane has it.
		expect(two.out).toEqual([RESET, new Uint8Array([1]), new Uint8Array([2])]);
	});

	it('a_bound_pane_disposed_while_the_other_reattaches_leaves_it_the_slot', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = await attach(client, ws, 't1', 1);
		const next = await reconnect(ws);
		const [req1] = next.requests('terminal.attach');
		next.receive({ type: 'response', requestId: req1.requestId, result: { slot: 3 } });
		await flush();
		const req2 = next.requests('terminal.attach')[1];
		one.handle.detach();
		next.receiveBinary(encodeFrame(Op.Output, 3, new Uint8Array([1])));
		next.receive({ type: 'response', requestId: req2.requestId, result: { slot: 3 } });
		await flush();
		expect(next.requests('terminal.detach')).toEqual([]);
		expect(two.out).toEqual([new Uint8Array([1])]);
	});

	it('a_detach_left_for_an_attach_that_then_fails_is_sent', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = client.attach('t1', () => undefined);
		await flush();
		one.handle.detach();
		expect(ws.requests('terminal.detach')).toEqual([]);
		ws.fail('terminal.attach', { kind: 'InvalidInput', message: 'no' });
		await expect(two).rejects.toMatchObject({ kind: 'InvalidInput' });
		expect(ws.requests('terminal.detach')).toMatchObject([{ params: { slot: 1 } }]);
	});

	it('a_process_error_from_the_core_is_not_a_lost_connection', async () => {
		const { client, ws } = await connected();
		const one = await attach(client, ws, 't1', 1);
		const two = client.attach('t1', () => undefined);
		await flush();
		one.handle.detach();
		ws.fail('terminal.attach', { kind: 'Process', message: 'no' });
		await expect(two).rejects.toMatchObject({ kind: 'Process' });
		expect(ws.requests('terminal.detach')).toMatchObject([{ params: { slot: 1 } }]);
	});

	it('a_throwing_websocket_rejects_waiters_and_retries', async () => {
		let throwOnce = true;
		class Throwing extends FakeWebSocket {
			constructor(url: string) {
				if (throwOnce) {
					throwOnce = false;
					throw new SyntaxError('bad url');
				}
				super(url);
			}
		}
		vi.stubGlobal('WebSocket', Throwing);
		const client = connectCore(async () => ({ url: 'nope', secret: 's', hostId: 'h' }));
		const rejected = expect(client.request('core.counts')).rejects.toMatchObject({
			kind: 'Disconnected',
			message: expect.stringContaining('could not open a connection to the core'),
		});
		await flush();
		await rejected;
		await vi.advanceTimersByTimeAsync(100);
		expect(FakeWebSocket.all).toHaveLength(1);
	});

	it('a_wrong_secret_is_reported_not_retried_forever', async () => {
		const client = connectCore(async () => ({ url: 'ws://x', secret: 'wrong', hostId: 'h' }));
		for (let i = 0; i < 3; i++) {
			await vi.advanceTimersByTimeAsync(2_000);
			const ws = latest();
			ws.onopen?.();
			// As a browser reports it: an error, then the close.
			ws.onerror?.();
			ws.onclose?.();
		}
		await expect(client.request('core.counts')).rejects.toMatchObject({
			kind: 'Process',
			message: expect.stringContaining('refused this window'),
		});
		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeWebSocket.all).toHaveLength(3);
	});

	it('status_follows_the_connection', async () => {
		const client = connectCore(async () => ({
			url: 'ws://127.0.0.1:7/',
			secret: 's',
			hostId: 'h',
		}));
		const seen: string[] = [];
		client.onStatus((s) => seen.push(s.state));
		expect(client.status().state).toBe('connecting');
		await flush();
		expect(client.status().url).toBe('ws://127.0.0.1:7/');
		const before = client.status();
		const ws = latest();
		ws.onopen?.();
		ws.receive(SERVER_INFO);
		expect(client.status()).toMatchObject({ state: 'connected', url: 'ws://127.0.0.1:7/' });
		ws.onclose?.();
		expect(client.status()).toMatchObject({
			state: 'connecting',
			error: 'the connection to the core closed',
		});
		expect(client.status()).not.toBe(before);
		expect(seen).toEqual(['connecting', 'connected', 'connecting']);
	});

	it('a_reconnect_is_reported_ahead_of_the_events_after_it', async () => {
		const { client, ws } = await connected();
		const seen: string[] = [];
		client.onStatus((s) => seen.push(s.state));
		client.on('delegationsChanged', () => seen.push('event'));
		ws.onclose?.();
		await vi.advanceTimersByTimeAsync(2_000);
		const next = latest();
		next.onopen?.();
		next.receive(SERVER_INFO);
		next.receive({ type: 'event', event: 'delegationsChanged', payload: { projectId: 'p' } });
		expect(seen).toEqual(['connecting', 'connected', 'event']);
	});

	it('status_is_failed_after_a_refusal', async () => {
		const client = connectCore(async () => ({ url: 'ws://x', secret: 'wrong', hostId: 'h' }));
		for (let i = 0; i < 3; i++) {
			await vi.advanceTimersByTimeAsync(2_000);
			const ws = latest();
			ws.onopen?.();
			ws.onclose?.();
		}
		expect(client.status()).toMatchObject({
			state: 'failed',
			error: expect.stringContaining('refused this window'),
		});
	});

	it('another_protocol_version_is_an_explicit_error', async () => {
		const client = connectCore(async () => ({ url: 'ws://x', secret: 's', hostId: 'h' }));
		const rejected = expect(client.request('core.counts')).rejects.toMatchObject({
			message: expect.stringContaining('protocol 2'),
		});
		await flush();
		const ws = latest();
		ws.onopen?.();
		ws.receive({ ...SERVER_INFO, protocolVersion: 2 });
		await rejected;
		expect(ws.closed).toBe(true);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeWebSocket.all).toHaveLength(1);
	});
	it('an_endpoint_error_no_retry_changes_fails_without_retrying', async () => {
		let asked = 0;
		const client = connectCore(async () => {
			asked += 1;
			throw { kind: 'NotFound', message: 'no Qursor core runs on box' } satisfies AppError;
		});
		await expect(client.request('core.counts')).rejects.toMatchObject({ kind: 'NotFound' });
		expect(client.status()).toMatchObject({ state: 'failed', error: 'no Qursor core runs on box' });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(asked).toBe(1);
	});

	it('an_unknown_host_key_says_what_to_do', async () => {
		const client = connectCore(async () => {
			throw { kind: 'HostKey', message: 'SHA256:abc' } satisfies AppError;
		});
		await flush();
		expect(client.status().error).toContain('open an SSH tab once to trust it');
	});

	it('a_lost_endpoint_keeps_retrying', async () => {
		let asked = 0;
		connectCore(async () => {
			asked += 1;
			throw { kind: 'Disconnected', message: 'tunnel dropped' } satisfies AppError;
		});
		await vi.advanceTimersByTimeAsync(5_000);
		expect(asked).toBeGreaterThan(2);
	});

	it('close_stops_retrying_and_fails_requests', async () => {
		const { client, ws } = await connected();
		client.close();
		expect(ws.closed).toBe(true);
		await expect(client.request('core.counts')).rejects.toMatchObject({ kind: 'Process' });
		await vi.advanceTimersByTimeAsync(10_000);
		expect(FakeWebSocket.all).toHaveLength(1);
		expect(client.status().state).toBe('failed');
	});
});

describe('a phone session (F52)', () => {
	/** A transport that signed in before it opened, as the phone's bridge. */
	function phoneSession() {
		let on!: SocketEvents;
		const sent: Array<string | Uint8Array> = [];
		const client = connectCore(
			async () => ({ url: 'locus:host-1', secret: '', hostId: 'host-1' }),
			{
				phone: true,
				openSocket: (_ep, events) => {
					on = events;
					return { send: (d) => void sent.push(d), close: () => undefined };
				},
			},
		);
		const json = () =>
			sent.filter((d) => typeof d === 'string').map((d) => JSON.parse(d) as ClientMsg);
		return { client, sent, json, events: () => on };
	}

	it('sends_no_hello_and_is_ready_on_ready', async () => {
		const { client, json, events } = phoneSession();
		await flush();
		events().open();
		expect(json()).toEqual([]);
		// The desktop's handshake is not the phone's.
		events().message(JSON.stringify(SERVER_INFO));
		expect(client.status().state).toBe('connecting');
		events().message(
			JSON.stringify({ type: 'ready', hostId: 'host-1', version: '0.0.0', device: {} }),
		);
		expect(client.status().state).toBe('connected');
		const answer = client.request('terminal.list');
		await flush();
		const req = json().find((m) => m.type === 'request');
		if (req?.type !== 'request') throw new Error('no request sent');
		events().message(JSON.stringify({ type: 'response', requestId: req.requestId, result: [] }));
		await expect(answer).resolves.toEqual([]);
	});

	it('never_sets_terminal_visibility', async () => {
		const { client, json, events } = phoneSession();
		client.setVisible('t1', true);
		await flush();
		events().open();
		events().message(
			JSON.stringify({ type: 'ready', hostId: 'host-1', version: '0.0.0', device: {} }),
		);
		client.setVisible('t2', true);
		await flush();
		expect(json().filter((m) => m.type === 'request')).toEqual([]);
	});
});

describe('a custom transport', () => {
	function transport(phone: boolean, onOpen?: (on: SocketEvents) => void) {
		const sockets: Array<{ on: SocketEvents; sent: Array<string | Uint8Array> }> = [];
		const client = connectCore(async () => ({ url: 'x', secret: 's', hostId: 'h' }), {
			phone,
			openSocket: (_ep, on) => {
				const sent: Array<string | Uint8Array> = [];
				sockets.push({ on, sent });
				onOpen?.(on);
				return { send: (d) => void sent.push(d), close: () => undefined };
			},
		});
		return { client, sockets };
	}

	it('an_event_from_inside_open_socket_is_not_lost', async () => {
		const { sockets } = transport(false, (on) => on.open());
		await flush();
		expect(JSON.parse(sockets[0].sent[0] as string)).toMatchObject({ type: 'hello' });
	});

	it('a_sync_failure_inside_open_socket_retries', async () => {
		let first = true;
		const { sockets } = transport(false, (on) => {
			if (first) on.error();
			first = false;
		});
		await vi.advanceTimersByTimeAsync(2_000);
		expect(sockets.length).toBe(2);
	});

	it('a_late_close_of_an_old_socket_is_not_a_refusal', async () => {
		const { client, sockets } = transport(false);
		await flush();
		for (let i = 0; i < 3; i++) {
			const cur = sockets[sockets.length - 1];
			cur.on.open();
			cur.on.closed();
			// The old socket reports its close again, late.
			cur.on.error();
			await vi.advanceTimersByTimeAsync(2_000);
		}
		// Three real refusals fail it; the late reports added none.
		expect(sockets.length).toBe(3);
		expect(client.status().state).toBe('failed');
	});

	it('a_phone_closed_before_ready_retries_and_never_fails', async () => {
		const { client, sockets } = transport(true);
		await flush();
		for (let i = 0; i < 5; i++) {
			const cur = sockets[sockets.length - 1];
			cur.on.open();
			cur.on.closed();
			await vi.advanceTimersByTimeAsync(2_000);
		}
		expect(client.status().state).toBe('connecting');
		expect(sockets.length).toBe(6);
	});
});
