import type { PhoneDevice } from '@factorai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
	forgetHost,
	hasLedger,
	isKnown,
	keepPhones,
	recordAllow,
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
	beforeEach(() => {
		const data = new Map<string, string>();
		vi.stubGlobal('localStorage', {
			getItem: (k: string) => data.get(k) ?? null,
			setItem: (k: string, v: string) => void data.set(k, v),
		});
	});

	it('knows a phone by key while allowing, then by id', () => {
		expect(hasLedger('h')).toBe(false);
		recordAllow('h', 'SHA256:a');
		expect(hasLedger('h')).toBe(true);
		expect(isKnown('h', phone('p1', 'SHA256:a'))).toBe(true);
		settleAllow('h', 'SHA256:a', 'p1');
		expect(isKnown('h', phone('p1', 'SHA256:a'))).toBe(true);
		// The same key paired again by someone else is another device.
		expect(isKnown('h', phone('p2', 'SHA256:a'))).toBe(false);
		expect(isKnown('other', phone('p1', 'SHA256:a'))).toBe(false);
	});

	it('forgets a denied allow, ignores revoked phones and keeps the live list', () => {
		recordAllow('h', 'SHA256:b');
		settleAllow('h', 'SHA256:b', null);
		expect(isKnown('h', phone('p3', 'SHA256:b'))).toBe(false);
		const devices = [phone('p1', 'SHA256:a'), phone('p4', 'SHA256:d', 5)];
		expect(unknownDevices('h', devices).map((d) => d.id)).toEqual(['p1']);
		keepPhones('h', devices);
		expect(unknownDevices('h', devices)).toEqual([]);
		forgetHost('h');
		expect(hasLedger('h')).toBe(false);
	});

	it('reads a damaged entry as empty', () => {
		localStorage.setItem('qursor.phoneLedger', '{not json');
		expect(hasLedger('h')).toBe(false);
	});
});
