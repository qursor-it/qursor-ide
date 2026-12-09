import { describe, expect, it } from 'vitest';
import { KEYS, linesToRun, modified, sendBytes } from './keys';

describe('what the phone types', () => {
	it('sends a line as a paste and Enter, bracketed when the program asked', () => {
		expect(sendBytes('ls', false)).toBe('ls\r');
		expect(sendBytes('a\nb', false)).toBe('a\rb\r');
		expect(sendBytes('a\nb', true)).toBe('\x1b[200~a\rb\x1b[201~\r');
	});

	it('asks before running several lines one by one', () => {
		expect(linesToRun('a\nb\r\nc', false)).toBe(3);
		expect(linesToRun('a\nb', true)).toBe(1);
		expect(linesToRun('a', false)).toBe(1);
	});

	it('applies the sticky Ctrl and Alt to a keystroke', () => {
		expect(modified('c', true, false)).toBe('\x03');
		expect(modified('C', true, false)).toBe('\x03');
		expect(modified('[', true, false)).toBe('\x1b');
		expect(modified('b', false, true)).toBe('\x1bb');
		expect(modified('x', true, true)).toBe('\x1b\x18');
		expect(modified('ab', true, false)).toBe('ab');
	});

	it('has the whole key row, F1 to F12 included', () => {
		const labels = KEYS.map((k) => k.label);
		for (const k of ['Esc', 'Tab', 'Shift-Tab', '^C', '^D', 'PgUp', 'PgDn', 'Home', 'End'])
			expect(labels).toContain(k);
		expect(labels.filter((l) => /^F\d+$/.test(l))).toHaveLength(12);
		expect(KEYS.find((k) => k.label === 'F12')?.seq).toBe('\x1b[24~');
	});
});
