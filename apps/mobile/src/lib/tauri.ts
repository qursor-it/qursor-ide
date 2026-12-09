import {
	connectCore,
	type CoreClient,
	type CoreSocket,
	type SocketEvents,
} from '@factorai/core-client';
import type { AppError, CoreEndpoint, PhoneLease } from '@factorai/types';
import { Channel, invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import {
	checkPermissions,
	Format,
	requestPermissions,
	scan,
} from '@tauri-apps/plugin-barcode-scanner';
import { getCurrent, onOpenUrl } from '@tauri-apps/plugin-deep-link';
import type { Bridge, PairedHost } from './bridge';

/** The JSON message's type byte on the phone's wire (F52). */
const JSON_TYPE = 0;

/** Each host's newest session in Rust: what a lease proof is bound to. */
const sessions = new Map<string, Promise<number>>();

/** A session Rust holds (`locus_open`), seen as a socket. Rust sends each
 *  message with its type byte, the core's `ready` first, and an empty one when
 *  the session ends. */
export function phoneSocket(endpoint: CoreEndpoint, on: SocketEvents): CoreSocket {
	const channel = new Channel<ArrayBuffer>();
	let opened = false;
	channel.onmessage = (data) => {
		const bytes = new Uint8Array(data);
		if (bytes.length === 0) return on.closed();
		if (!opened) {
			opened = true;
			on.open();
		}
		if (bytes[0] === JSON_TYPE) on.message(new TextDecoder().decode(bytes.subarray(1)));
		else on.message(bytes.slice().buffer);
	};
	const conn = invoke<number>('locus_open', { hostId: endpoint.hostId, on: channel });
	if (endpoint.hostId) sessions.set(endpoint.hostId, conn);
	// One at a time, so the core gets them in the order they were sent.
	let queue: Promise<unknown> = conn;
	return {
		send(data) {
			const bytes =
				typeof data === 'string'
					? new Uint8Array([JSON_TYPE, ...new TextEncoder().encode(data)])
					: data;
			queue = queue
				.then(() => conn)
				.then((id) => invoke('locus_send', { conn: id, data: Array.from(bytes) }))
				.catch(() => undefined);
		},
		close() {
			channel.onmessage = () => undefined;
			// Behind what was sent before it.
			queue = queue
				.then(() => conn)
				.then((id) => invoke('locus_close', { conn: id }))
				.catch(() => undefined);
		},
	};
}

/** What the client fails with for good: retrying cannot help. */
const final = (kind: AppError['kind'], message: string): AppError => ({ kind, message });

export function tauriBridge(): Bridge {
	const clients = new Map<string, CoreClient>();
	const hosts = () => invoke<PairedHost[]>('locus_hosts');
	return {
		unlock: () => invoke('locus_unlock'),
		lock: () => invoke('locus_lock'),
		onLocked(cb) {
			const stop = listen('locus://locked', () => cb());
			return () => void stop.then((off) => off());
		},
		hosts,
		fingerprint: () => invoke<string>('locus_fingerprint'),
		async pair(link, deviceName) {
			const host = await invoke<PairedHost>('locus_pair', { link, deviceName });
			// A client that stopped on the old pairing's refusal would stay stopped.
			clients.get(host.hostId)?.close();
			clients.delete(host.hostId);
			return host;
		},
		cancelPair: () => void invoke('locus_cancel_pair').catch(() => undefined),
		// Only a phone registers the scanner (`lib.rs`).
		scan: /Android/i.test(navigator.userAgent) ? scanCode : undefined,
		links(cb) {
			let live = true;
			const each = (urls: string[] | null) => live && urls?.forEach(cb);
			void getCurrent().then(each, () => undefined);
			const stop = onOpenUrl(each);
			return () => {
				live = false;
				void stop.then((off) => off());
			};
		},
		async lease(hostId) {
			const client = this.client(hostId);
			const { nonce } = await client.request<{ nonce: string }>('lease.challenge');
			const conn = sessions.get(hostId);
			if (!conn) throw final('NotFound', 'Not connected to this host');
			// A reconnect in between binds the proof to another session: the
			// host then has no challenge for it, and the phone asks again.
			const sig = await invoke<string>('locus_lease_proof', { conn: await conn, nonce });
			return client.request<PhoneLease>('lease.open', { sig });
		},
		async confirm(hostId, method, params) {
			const client = this.client(hostId);
			const { nonce, summary } = await client.request<{ nonce: string; summary: string }>(
				'confirm.prepare',
				{ method, params },
			);
			return {
				summary,
				async run() {
					const conn = sessions.get(hostId);
					if (!conn) throw final('NotFound', 'Not connected to this host');
					const sig = await invoke<string>('locus_confirm_proof', {
						conn: await conn,
						nonce,
						summary,
					});
					return client.request('confirm.run', { nonce, sig });
				},
			};
		},
		client(hostId) {
			let client = clients.get(hostId);
			if (!client) {
				client = connectCore(
					async () => {
						const host = (await hosts()).find((h) => h.hostId === hostId);
						if (!host) throw final('NotFound', 'This host is not paired');
						if (host.pairAgain) {
							throw final('Unauthenticated', 'The host no longer knows this phone: pair it again');
						}
						return { url: `locus:${hostId}`, secret: '', hostId };
					},
					{ phone: true, openSocket: phoneSocket },
				);
				clients.set(hostId, client);
			}
			return client;
		},
		async forget(hostId) {
			clients.get(hostId)?.close();
			clients.delete(hostId);
			await invoke('locus_forget', { hostId });
		},
	};
}

async function scanCode(): Promise<string> {
	const allowed =
		(await checkPermissions()) === 'granted' || (await requestPermissions()) === 'granted';
	if (!allowed) throw new Error('Locus needs the camera to scan the code');
	return (await scan({ formats: [Format.QRCode] })).content;
}
