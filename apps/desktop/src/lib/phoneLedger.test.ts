import type { PhoneDevice } from '@factorai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	forgetHost,
	isKnown,
	keepPhones,
	markReviewed,
	recordAllow,
	reviewed,
	settleAllow,
	unknownDevices,
} from './phoneLedger';

const phone = (id: string, fingerprint: string, revokedAt: number | null = null): PhoneDevice => ({
	id,
	name: id,
	role: 'owner',
	scopes: ['read'],
	fingerprint,
	pairedAt: 1,
	lastUsedAt: 1,
	revokedAt,
	revokedReason: null,
});

describe('phone ledger', () => {
	// The unit lane runs in node, which has no localStorage.
	let data: Map<string, string>;
	beforeEach(() => {
		data = new Map();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
		});
	});

	it('knows a phone by key while allowing, then by id', () => {
		recordAllow('h', 'SHA256:a');
		expect(isKnown('h', phone('p1', 'SHA256:a'))).toBe(true);
		settleAllow('h', 'SHA256:a', 'p1');
		expect(isKnown('h', phone('p1', 'SHA256:a'))).toBe(true);
		// The same key paired again by someone else is another device.
		expect(isKnown('h', phone('p2', 'SHA256:a'))).toBe(false);
		expect(isKnown('other', phone('p1', 'SHA256:a'))).toBe(false);
	});

	it('an allow or a deny does not count as reviewing the host', () => {
		recordAllow('h', 'SHA256:b');
		settleAllow('h', 'SHA256:b', null);
		expect(isKnown('h', phone('p3', 'SHA256:b'))).toBe(false);
		expect(reviewed('h')).toBe(false);
		markReviewed('h');
		expect(reviewed('h')).toBe(true);
	});

	it('keep adopts the live phones, ignores revoked ones and spares an allow in flight', () => {
		recordAllow('h', 'SHA256:new');
		const devices = [phone('p1', 'SHA256:a'), phone('p4', 'SHA256:d', 5)];
		expect(unknownDevices('h', devices).map((d) => d.id)).toEqual(['p1']);
		keepPhones('h', devices);
		expect(reviewed('h')).toBe(true);
		expect(unknownDevices('h', devices)).toEqual([]);
		expect(isKnown('h', phone('p9', 'SHA256:new'))).toBe(true);
		forgetHost('h');
		expect(reviewed('h')).toBe(false);
		expect(isKnown('h', phone('p1', 'SHA256:a'))).toBe(false);
	});

	it('reads damaged storage as empty', () => {
		data.set('qursor.phoneLedger', '{not json');
		expect(isKnown('h', phone('p1', 'x'))).toBe(false);
		data.set('qursor.phoneLedger', JSON.stringify({ v: 2, hosts: { h: { entries: 'no' } } }));
		expect(isKnown('h', phone('p1', 'x'))).toBe(false);
	});
});
