import { describe, expect, it } from 'vitest';
import { routineSessionLabel } from './cron';
describe('routineSessionLabel', () => {
	it('names the routine and when this run started, absolutely', () => {
		// Two runs of the same daily routine are otherwise identical rows until
		// Claude writes a transcript to take a title from — and the stamp is
		// absolute, because "Today" stops being true at midnight on a row you
		// scroll past days later.
		const origin = {
			routineName: 'Nightly triage',
			startedAt: new Date(2026, 7, 29, 2, 0).getTime(),
		};
		expect(routineSessionLabel(origin, true)).toBe('Nightly triage · 29/08 2:00');
		expect(routineSessionLabel(origin, false)).toBe('Nightly triage · 29/08 2:00 AM');
	});
});
