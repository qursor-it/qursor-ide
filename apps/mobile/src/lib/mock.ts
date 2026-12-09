import type { CoreClient, CoreStatus } from '@factorai/core-client';
import type { Bridge, PairedHost } from './bridge';

/** What a test installs on `window.__LOCUS_MOCK__` before the app loads. */
interface LocusMock {
	hosts?: PairedHost[];
	fingerprint?: string;
	/** The host a pairing yields; absent, pairing fails as a real build would. */
	pairs?: PairedHost;
	/** Answers by host, then method. A method not here fails "not found". */
	calls?: Record<string, Record<string, unknown>>;
	/** What each terminal shows on attach. */
	screens?: Record<string, string>;
	/** What a scan reads; absent, the phone has no scanner. */
	scan?: string;
	/** The link the app is opened with. */
	link?: string;
	/** What the phone typed, each write decoded, for a test to read. */
	written?: string[];
	/** Every request with its params, for a test to read. */
	requested?: { method: string; params: unknown }[];
	/** The calls the human confirmed and the phone ran. */
	confirmed?: { method: string; params: unknown }[];
	/** What the biometric check fails with; absent, it passes. */
	unlock?: { kind: string; message: string };
	/** How many times the app asked for the biometric. */
	unlocks?: number;
	/** What `confirm.run` fails with, as the host's error. */
	confirmFails?: { kind: string; message: string };
}

declare global {
	interface Window {
		__LOCUS_MOCK__?: LocusMock;
	}
}

const PREFIX = 'locus://pair?code=';

function mockClient(hostId: string, mock: LocusMock): CoreClient {
	const status: CoreStatus = { state: 'connected', since: Date.now() };
	return {
		status: () => status,
		onStatus: () => () => undefined,
		async request<T>(method: string, params?: unknown) {
			mock.requested = [...(mock.requested ?? []), { method, params }];
			const calls = mock.calls?.[hostId] ?? {};
			if (!(method in calls)) throw { kind: 'NotFound', message: `unknown method ${method}` };
			return calls[method] as T;
		},
		// A test pushes an event with `locus-mock-event` ({event, payload}).
		on(event, cb) {
			const each = (e: Event) => {
				const { event: name, payload } = (e as CustomEvent<{ event: string; payload: unknown }>)
					.detail;
				if (name === event) (cb as (p: unknown) => void)(payload);
			};
			window.addEventListener('locus-mock-event', each);
			return () => window.removeEventListener('locus-mock-event', each);
		},
		async attach(terminalId, onOutput) {
			const screen = mock.screens?.[terminalId];
			if (screen) queueMicrotask(() => onOutput(new TextEncoder().encode(screen)));
			return { slot: 1, detach: () => undefined };
		},
		write(_slot, bytes) {
			mock.written = [...(mock.written ?? []), new TextDecoder().decode(bytes)];
		},
		resize: () => undefined,
		setVisible: () => undefined,
		close: () => undefined,
	};
}

/** The browser's bridge: what `window.__LOCUS_MOCK__` says, nothing more. */
export function mockBridge(): Bridge {
	const mock = (): LocusMock => window.__LOCUS_MOCK__ ?? {};
	const clients = new Map<string, CoreClient>();
	let forgotten = new Set<string>();
	return {
		async unlock() {
			const m = mock();
			m.unlocks = (m.unlocks ?? 0) + 1;
			if (m.unlock) throw m.unlock;
		},
		lock: async () => undefined,
		onLocked(cb) {
			window.addEventListener('locus-mock-locked', cb);
			return () => window.removeEventListener('locus-mock-locked', cb);
		},
		hosts: async () => (mock().hosts ?? []).filter((h) => !forgotten.has(h.hostId)),
		fingerprint: async () => mock().fingerprint ?? 'SHA256:unknown',
		async pair(link) {
			if (!link.startsWith(PREFIX))
				throw new Error('Not a pairing link: it starts with locus://pair');
			const host = mock().pairs;
			if (!host) throw new Error('This build cannot pair yet');
			forgotten = new Set([...forgotten].filter((id) => id !== host.hostId));
			mock().hosts = [...(mock().hosts ?? []).filter((h) => h.hostId !== host.hostId), host];
			return host;
		},
		cancelPair: () => undefined,
		scan: mock().scan === undefined ? undefined : async () => mock().scan ?? '',
		links(cb) {
			const link = mock().link;
			let live = true;
			if (link) queueMicrotask(() => live && cb(link));
			// A link the system hands over while the app is already open.
			const later = (e: Event) => cb((e as CustomEvent<string>).detail);
			window.addEventListener('locus-mock-link', later);
			return () => {
				live = false;
				window.removeEventListener('locus-mock-link', later);
			};
		},
		async lease(hostId) {
			const calls = mock().calls?.[hostId] ?? {};
			if (!('lease.open' in calls)) throw { kind: 'Unauthenticated', message: 'no lease' };
			return calls['lease.open'] as { idleMs: number; capMs: number };
		},
		async confirm(hostId, method, params) {
			const calls = mock().calls?.[hostId] ?? {};
			const prepared = calls['confirm.prepare'] as { summary: string } | undefined;
			if (!prepared) throw { kind: 'NotFound', message: 'no confirmation' };
			return {
				summary: prepared.summary,
				async run() {
					const m = mock();
					if (m.confirmFails) throw m.confirmFails;
					m.confirmed = [...(m.confirmed ?? []), { method, params }];
					return null;
				},
			};
		},
		client(hostId) {
			let client = clients.get(hostId);
			if (!client) clients.set(hostId, (client = mockClient(hostId, mock())));
			return client;
		},
		async forget(hostId) {
			forgotten.add(hostId);
			clients.get(hostId)?.close();
			clients.delete(hostId);
		},
	};
}
