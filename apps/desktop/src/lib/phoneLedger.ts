import type { PhoneDevice } from '@factorai/types';

/** The phones this desktop allowed, by host (ADR-0142 §5), in the desktop's
 *  own storage, which a server cannot write. Read fresh and written at once,
 *  not through a persisted store: every window shares it, and the core tells
 *  them a phone paired before `phone.allow` answers the one that allowed it. */
const KEY = 'qursor.phoneLedger';

interface Entry {
	/** Null while `phone.allow` has not answered: the key is known, the id not yet. */
	deviceId: string | null;
	fingerprint: string;
	allowedAt: number;
}

type Hosts = Record<string, Entry[]>;

function read(): Hosts {
	try {
		const raw = JSON.parse(localStorage.getItem(KEY) ?? 'null') as { v?: number; hosts?: Hosts };
		return raw?.v === 1 && raw.hosts && typeof raw.hosts === 'object' ? raw.hosts : {};
	} catch {
		return {};
	}
}

function write(hosts: Hosts): void {
	localStorage.setItem(KEY, JSON.stringify({ v: 1, hosts }));
}

function update(hostId: string, change: (entries: Entry[]) => Entry[]): void {
	const hosts = read();
	hosts[hostId] = change(hosts[hostId] ?? []);
	write(hosts);
}

/** Whether this desktop has a list for the host at all: without one, every
 *  phone there is unknown, and that is a first run, not an intrusion. */
export function hasLedger(hostId: string): boolean {
	return hostId in read();
}

/** Before `phone.allow`: the key the human is allowing. */
export function recordAllow(hostId: string, fingerprint: string): void {
	update(hostId, (e) => [
		...e.filter((x) => !(x.deviceId === null && x.fingerprint === fingerprint)),
		{ deviceId: null, fingerprint, allowedAt: Math.floor(Date.now() / 1000) },
	]);
}

/** After it: the id the core gave, or nothing on a deny or an error. */
export function settleAllow(hostId: string, fingerprint: string, deviceId: string | null): void {
	update(hostId, (e) =>
		e.flatMap((x) =>
			x.deviceId === null && x.fingerprint === fingerprint
				? deviceId
					? [{ ...x, deviceId }]
					: []
				: [x],
		),
	);
}

/** Allowed here: by id, or by key while the allow has not answered. A revoked
 *  key paired again gets a new id, so it is not taken for the old one. */
export function isKnown(hostId: string, device: Pick<PhoneDevice, 'id' | 'fingerprint'>): boolean {
	return (read()[hostId] ?? []).some((x) =>
		x.deviceId === null ? x.fingerprint === device.fingerprint : x.deviceId === device.id,
	);
}

/** The host's live phones this desktop did not allow. */
export function unknownDevices(hostId: string, devices: PhoneDevice[]): PhoneDevice[] {
	return devices.filter((d) => d.revokedAt === null && !isKnown(hostId, d));
}

/** "Keep these phones": the host's live phones become this desktop's list. */
export function keepPhones(hostId: string, devices: PhoneDevice[]): void {
	update(hostId, () =>
		devices
			.filter((d) => d.revokedAt === null)
			.map((d) => ({ deviceId: d.id, fingerprint: d.fingerprint, allowedAt: d.pairedAt })),
	);
}

/** A server deleted from the book takes its list with it. */
export function forgetHost(hostId: string): void {
	const hosts = read();
	delete hosts[hostId];
	write(hosts);
}
