import type { ThemeMedia } from '@lib/theme';
import { describe, expect, it } from 'vitest';
import {
	currentMotion,
	installMotion,
	type MotionPref,
	motionPrefOf,
	resolveMotion,
} from './motion';

describe('resolveMotion', () => {
	it.each([
		['on', true, 'full'],
		['on', false, 'full'],
		['off', true, 'reduced'],
		['off', false, 'reduced'],
		['system', true, 'reduced'],
		['system', false, 'full'],
	] as const)('%s with OS reduce=%s is %s', (pref, osReduce, expected) => {
		expect(resolveMotion(pref, osReduce)).toBe(expected);
	});
});

describe('motionPrefOf', () => {
	it('keeps known values and sends anything else to system', () => {
		expect(motionPrefOf('on')).toBe('on');
		expect(motionPrefOf('off')).toBe('off');
		expect(motionPrefOf('system')).toBe('system');
		expect(motionPrefOf('sometimes')).toBe('system');
		expect(motionPrefOf(undefined)).toBe('system');
	});
});

describe('installMotion', () => {
	it('writes data-motion and follows the OS and the preference', () => {
		const attrs = new Map<string, string>();
		const mediaListeners = new Set<() => void>();
		const prefListeners = new Set<() => void>();
		let pref: MotionPref = 'system';
		const media: ThemeMedia & { matches: boolean } = {
			matches: false,
			addEventListener: (_: 'change', cb: () => void) => mediaListeners.add(cb),
			removeEventListener: (_: 'change', cb: () => void) => mediaListeners.delete(cb),
		};
		installMotion({
			getPref: () => pref,
			subscribePref: (cb) => {
				prefListeners.add(cb);
				return () => prefListeners.delete(cb);
			},
			media,
			root: { setAttribute: (n, v) => attrs.set(n, v) },
		});
		expect(attrs.get('data-motion')).toBe('full');

		media.matches = true;
		for (const cb of mediaListeners) cb();
		expect(attrs.get('data-motion')).toBe('reduced');
		expect(currentMotion()).toBe('reduced');

		pref = 'on';
		for (const cb of prefListeners) cb();
		expect(attrs.get('data-motion')).toBe('full');
	});
});
