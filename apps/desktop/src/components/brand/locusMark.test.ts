import { describe, expect, it } from 'vitest';
import { DROP_KEYFRAMES, DROP_STILL, markRepeatCount } from './locusMark';

describe('markRepeatCount', () => {
	it('is the still frame when not animated or when motion is reduced', () => {
		expect(markRepeatCount(false, 'full')).toBeNull();
		expect(markRepeatCount('loop', 'reduced')).toBeNull();
		expect(markRepeatCount('once', 'reduced')).toBeNull();
	});

	it('loops forever or runs once under full motion', () => {
		expect(markRepeatCount('loop', 'full')).toBe('indefinite');
		expect(markRepeatCount('once', 'full')).toBe('1');
	});
});

describe('the keyframes', () => {
	it('start and end on the still, so a run is seamless', () => {
		expect(DROP_KEYFRAMES[0]).toBe(DROP_STILL);
		expect(DROP_KEYFRAMES[3]).toBe(DROP_STILL);
	});
});
