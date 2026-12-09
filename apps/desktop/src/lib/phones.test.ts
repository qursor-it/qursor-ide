import { describe, expect, it } from 'vitest';
import {
	endpointFor,
	markAllowedHere,
	pairedElsewhere,
	servedEndpoint,
	suggestBind,
} from './phones';

describe('suggestBind', () => {
	const lo = { ip: '127.0.0.1', iface: 'lo' };
	const lan = { ip: '192.168.1.9', iface: 'eth0' };
	const ts = { ip: '100.101.2.3', iface: 'tailscale0' };
	const cgnat = { ip: '100.70.0.4', iface: 'ens3' };

	it('prefers a Tailscale interface, then a private address, then loopback', () => {
		expect(suggestBind([lo, lan, ts])).toBe('100.101.2.3');
		expect(suggestBind([lo, lan])).toBe('192.168.1.9');
		expect(suggestBind([lo])).toBe('127.0.0.1');
		expect(suggestBind([])).toBe('127.0.0.1');
	});

	it('does not take carrier-grade NAT for Tailscale', () => {
		expect(suggestBind([lo, cgnat, lan])).toBe('100.70.0.4');
		expect(suggestBind([lo, lan, cgnat, ts])).toBe('100.101.2.3');
	});
});

describe('endpointFor', () => {
	it('builds the phone URL, bracketing IPv6, and refuses loopback', () => {
		expect(endpointFor('100.101.2.3', 6768)).toBe('ws://100.101.2.3:6768/locus/1');
		expect(endpointFor('fd7a:115c:a1e0::1', 7000)).toBe('ws://[fd7a:115c:a1e0::1]:7000/locus/1');
		expect(endpointFor('127.0.0.1', 6768)).toBeNull();
		expect(endpointFor('::1', 6768)).toBeNull();
	});

	it('accepts only a ws or wss URL for tailscale serve', () => {
		expect(servedEndpoint(' wss://box.tail1.ts.net/locus/1 ')).toBe(
			'wss://box.tail1.ts.net/locus/1',
		);
		expect(servedEndpoint('https://box.tail1.ts.net')).toBeNull();
		expect(servedEndpoint('box')).toBeNull();
		expect(servedEndpoint('ws://box.tail1.ts.net/locus/1')).toBeNull();
		expect(servedEndpoint('wss://127.0.0.1:6768/locus/1')).toBeNull();
		expect(servedEndpoint('wss://localhost/locus/1')).toBeNull();
		expect(servedEndpoint('wss://[::1]/locus/1')).toBeNull();
	});
});

describe('pairedElsewhere', () => {
	it('is news unless this window allowed that key', () => {
		expect(pairedElsewhere('SHA256:a')).toBe(true);
		markAllowedHere('SHA256:a');
		expect(pairedElsewhere('SHA256:a')).toBe(false);
		expect(pairedElsewhere('SHA256:b')).toBe(true);
	});
});
