import type { PhoneDevice, PhoneStatus } from '@factorai/types';
import { toast } from '@factorai/ui';
import { formatError } from '@lib/errors';
import { isKnown, markReviewed, reviewed, unknownDevices } from '@lib/phoneLedger';
import { cmd } from '@lib/tauri';
import type { CoreClient } from './client';

async function serverName(hostId: string): Promise<string> {
	const book = await cmd.listServers().catch(() => null);
	return book?.servers.find((s) => s.id === hostId)?.name ?? 'a server';
}

/** One warning per phone, replaced rather than stacked on a reconnect. */
function warnUnknown(host: CoreClient, hostId: string, name: string, d: PhoneDevice): void {
	toast(`Paired without this desktop: ${d.name}`, {
		id: `unknown-phone-${hostId}-${d.id}`,
		description: `On ${name} · ${d.fingerprint}. Revoke it if you do not recognise it.`,
		duration: Infinity,
		action: {
			label: 'Revoke',
			onClick: () => {
				host
					.request('phone.revoke', { deviceId: d.id })
					.catch((e: unknown) => toast.error(`Revoke failed: ${formatError(e)}`));
			},
		},
	});
}

/** On each connection, the host's phones against this desktop's ledger
 *  (ADR-0142 §5). A host not reviewed yet is a first run: one notice, no alarm
 *  per phone, and the review happens in Phones…. */
async function check(host: CoreClient, hostId: string): Promise<void> {
	const status = await host.request<PhoneStatus>('phone.status');
	if (!status.available) return;
	const unknown = unknownDevices(hostId, await host.request<PhoneDevice[]>('phone.devices'));
	if (unknown.length === 0) return markReviewed(hostId);
	const name = await serverName(hostId);
	if (!reviewed(hostId)) {
		const n = unknown.length === 1 ? 'One phone' : `${unknown.length} phones`;
		toast(`${n} on ${name} ${unknown.length === 1 ? 'is' : 'are'} not in this desktop's list`, {
			id: `unknown-phones-${hostId}`,
			description: 'Open Phones… on that server to review them and keep the ones you know.',
			duration: Infinity,
		});
		return;
	}
	for (const d of unknown) warnUnknown(host, hostId, name, d);
}

/** Watches a server's core for phones this desktop did not allow: when it
 *  connects, and when one pairs while it is connected (ADR-0142 §4, §5). */
export function watchPhones(hostId: string, host: CoreClient): void {
	let state = host.status().state;
	const run = () =>
		check(host, hostId).catch((e: unknown) => console.warn('phone check failed', e));
	if (state === 'connected') void run();
	host.onStatus((s) => {
		if (s.state === 'connected' && state !== 'connected') void run();
		state = s.state;
	});
	// "Typing on {device}" (F52, ADR-0145): the core repeats it every 2 s while
	// the phone types, so one toast per terminal stays up until 5 s after.
	host.on('phoneTyping', (t) => {
		void serverName(hostId).then((name) =>
			toast(`Typing on ${t.deviceName}`, {
				id: `phone-typing-${hostId}-${t.terminalId}`,
				description: `A phone is typing into a terminal on ${name}.`,
				duration: 5000,
			}),
		);
	});
	host.on('phonePaired', (p) => {
		if (isKnown(hostId, p.device)) return;
		void serverName(hostId).then((name) => warnUnknown(host, hostId, name, p.device));
	});
}
