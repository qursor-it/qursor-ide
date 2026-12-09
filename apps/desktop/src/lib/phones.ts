import type { PhoneBindCandidate, PhoneScope } from '@factorai/types';

/** The presets of F52's pairing dialog, as the core names them (ADR-0139 §2). */
export const FULL_CONTROL: PhoneScope[] = ['read', 'answer', 'input', 'lifecycle', 'device-self'];
export const WATCH_AND_ANSWER: PhoneScope[] = ['read', 'answer', 'device-self'];

export const PHONE_PORT = 6768;

export function isLoopback(ip: string): boolean {
	return ip === '::1' || ip.startsWith('127.');
}

/** Tailscale's 100.64.0.0/10. Carrier-grade NAT uses it too, so the interface
 *  name has to agree before it is suggested as Tailscale. */
function inTailscaleRange(ip: string): boolean {
	const [a, b] = ip.split('.').map(Number);
	return a === 100 && b >= 64 && b < 128;
}

function isTailscale(c: PhoneBindCandidate): boolean {
	const iface = c.iface.toLowerCase();
	const named = iface.startsWith('tailscale') || iface.startsWith('utun');
	return named && (inTailscaleRange(c.ip) || c.ip.toLowerCase().startsWith('fd7a:115c:a1e0:'));
}

/** What the listener dialog selects first (F52): a Tailscale interface, then
 *  a private address, then loopback, which means `tailscale serve`. */
export function suggestBind(candidates: PhoneBindCandidate[]): string {
	const pick =
		candidates.find(isTailscale) ??
		candidates.find((c) => !isLoopback(c.ip) && !c.ip.includes(':')) ??
		candidates.find((c) => !isLoopback(c.ip)) ??
		candidates.find((c) => isLoopback(c.ip));
	return pick?.ip ?? '127.0.0.1';
}

/** The URL a phone dials for a listener on `bind`. Null on loopback: the phone
 *  cannot reach it, and only the human knows the `tailscale serve` URL. */
export function endpointFor(bind: string, port: number): string | null {
	if (isLoopback(bind)) return null;
	const host = bind.includes(':') ? `[${bind}]` : bind;
	return `ws://${host}:${port}/locus/1`;
}

/** A typed `tailscale serve` URL, or null when it is not a ws/wss URL. */
export function servedEndpoint(typed: string): string | null {
	try {
		const url = new URL(typed.trim());
		const host = url.hostname.replace(/^\[|\]$/g, '');
		// `tailscale serve` is HTTPS, and a loopback URL is the phone's own.
		const local = host === 'localhost' || isLoopback(host);
		return url.protocol === 'wss:' && !local ? url.toString() : null;
	} catch {
		return null;
	}
}

/** Phones this window allowed: the `phonePaired` every desktop hears is news
 *  only to the others (ADR-0142 §4). */
const allowedHere = new Set<string>();

/** By key fingerprint, which the pair request already carries: the device id
 *  exists only once the core answers, after its event. */
export function markAllowedHere(fingerprint: string): void {
	allowedHere.add(fingerprint);
}

/** Whether a `phonePaired` for this device is news to this window. */
export function pairedElsewhere(fingerprint: string): boolean {
	return !allowedHere.has(fingerprint);
}
