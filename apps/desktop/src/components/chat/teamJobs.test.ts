import { expect, it } from 'vitest';
import { parseTeam, readyJobs } from './teamJobs';
import type { ChatDelegate } from './delegates';
it('requires a leading provider mention and preserves continuation lines', () => {
	expect(parseTeam('Look at @codex or @file')).toEqual([]);
	expect(parseTeam('@codex Read @src/main.ts\ncheck tests\n@Claude Review')).toEqual([
		{ provider: 'codex', text: 'Read @src/main.ts\ncheck tests' },
		{ provider: 'claude', text: 'Review' },
	]);
});
it('serializes Auto per checkout and respects the parallel limit', () => {
	const job = (id: string): ChatDelegate => ({
		id,
		messages: [],
		scheduled: true,
		selection: { provider: 'codex', model: '', effort: '' },
	});
	expect([
		...readyJobs(
			[
				job('a'),
				job('b'),
				{ ...job('c'), initialMode: 'plan' },
				{ ...job('d'), checkoutPath: '/other' },
			],
			3,
			'/repo',
		),
	]).toEqual(['a', 'c', 'd']);
	expect([
		...readyJobs(
			[{ ...job('a'), busy: true }, job('b'), { ...job('c'), initialMode: 'plan' }],
			1,
			'/repo',
		),
	]).toEqual([]);
});
