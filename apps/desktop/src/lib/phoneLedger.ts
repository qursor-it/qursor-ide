import type { PhoneDevice } from '@factorai/types';

/** The phones this desktop allowed, by host (ADR-0142 §5), in the desktop's
 *  own storage, which a server cannot write. Read fresh and written at once,
 *  not through a persisted store: every window shares it, and the core tells
 *  them a phone paired before `phone.allow` answers the one that allowed it. */
const KEY = 'qursor.phoneLedger';

interface Entry {
	/** Null until `phone.allow` answers: the key is known, the id not yet. */
	deviceId: string | null;
	fingerprint: string;
	allowedAt: number;
}

interface Host {
	/** The human has seen this host's phones against the list: Keep, or a
	 *  check that found none missing. Until then, phones paired before the list
	 *  existed are a first run, not an intrusion. */
	reviewed: boolean;
	entries: Entry[];
}

type Hosts = Record<string, Host>;

function read(): Hosts {
	try {
		const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { v?: number; hosts?: unknown };
		if (raw?.v !== 2 || !raw.hosts || typeof raw.hosts !== 'object') return {};
		const hosts: Hosts = {};
		for (const [id, h] of Object.entries(raw.hosts as Record<string, Partial<Host>>)) {
			hosts[id] = {
				reviewed: h?.reviewed === true,
				entries: Array.isArray(h?.entries) ? h.entries : [],
			};
		}
		return hosts;
	} catch {
		return {};
	}
}

function write(hosts: Hosts): void {
	localStorage.setItem(KEY, JSON.stringify({ v: 2, hosts }));
}

function update(hostId: string, change: (h: Host) => Host): void {
	const hosts = read();
	hosts[hostId] = change(hosts[hostId] ?? { reviewed: false, entries: [] });
	write(hosts);
}

const pending = (x: Entry) => x.deviceId === null;

/** Whether the human has reviewed this host's phones against the list. */
export function reviewed(hostId: string): boolean {
	return read()[hostId]?.reviewed ?? false;
}

/** Before `phone.allow`: the key the human is allowing. */
export function recordAllow(hostId: string, fingerprint: string): void {
	update(hostId, (h) => ({
		...h,
		entries: [
			...h.entries.filter((x) => !(pending(x) && x.fingerprint === fingerprint)),
			{ deviceId: null, fingerprint, allowedAt: Math.floor(Date.now() / 1000) },
		],
	}));
}

/** The core's answer: the id it gave, or null for a deny or a code gone. On
 *  an error there is no answer to settle with, and the entry stays pending:
 *  the core may have paired the phone before the reply was lost. */
export function settleAllow(hostId: string, fingerprint: string, deviceId: string | null): void {
	update(hostId, (h) => ({
		...h,
		entries: h.entries.flatMap((x) =>
			pending(x) && x.fingerprint === fingerprint ? (deviceId ? [{ ...x, deviceId }] : []) : [x],
		),
	}));
}

/** Allowed here: by id, or by key while the allow has not answered. A revoked
 *  key paired again gets a new id, so it is not taken for the old one. */
export function isKnown(hostId: string, device: Pick<PhoneDevice, 'id' | 'fingerprint'>): boolean {
	return (read()[hostId]?.entries ?? []).some((x) =>
		pending(x) ? x.fingerprint === device.fingerprint : x.deviceId === device.id,
	);
}

/** The host's live phones this desktop did not allow. */
export function unknownDevices(hostId: string, devices: PhoneDevice[]): PhoneDevice[] {
	return devices.filter((d) => d.revokedAt === null && !isKnown(hostId, d));
}

/** Nothing is missing from the list: the host counts as reviewed from now on. */
export function markReviewed(hostId: string): void {
	if (!reviewed(hostId)) update(hostId, (h) => ({ ...h, reviewed: true }));
}

/** "Keep these phones": the live phones the human sees join the list; an
 *  allow still waiting for its answer stays. */
export function keepPhones(hostId: string, devices: PhoneDevice[]): void {
	update(hostId, (h) => ({
		reviewed: true,
		entries: [
			...h.entries.filter(pending),
			...devices
				.filter((d) => d.revokedAt === null)
				.map((d) => ({ deviceId: d.id, fingerprint: d.fingerprint, allowedAt: d.pairedAt })),
		],
	}));
}

/** A server deleted from the book takes its list with it. */
export function forgetHost(hostId: string): void {
	const hosts = read();
	delete hosts[hostId];
	write(hosts);
}
