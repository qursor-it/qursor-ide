import { describe, expect, it } from 'vitest';
import {
	keepOrStopSentence,
	needsQuitConfirm,
	quitConfirmSentence,
	restartSentence,
	staleQuitSentence,
} from './quitConfirm';

describe('needsQuitConfirm', () => {
	it('asks while any agent session is live, working or not', () => {
		// Updating stops every session: an idle one must not die without a word.
		expect(needsQuitConfirm({ live: 4, working: 0 })).toBe(true);
		expect(needsQuitConfirm({ live: 4, working: 1 })).toBe(true);
	});

	it('does not ask when nothing is live', () => {
		expect(needsQuitConfirm({ live: 0, working: 0 })).toBe(false);
	});
});

describe('quitConfirmSentence', () => {
	it('counts what dies, not what is working', () => {
		// The load-bearing assertion. Quitting here ends four processes; a
		// sentence built from `working` would say one and be believed.
		expect(quitConfirmSentence({ live: 4, working: 1 }, 'Quitting')).toBe(
			'An agent is working in 1 of 4 live sessions. Quitting terminates all 4 — work in progress is lost.',
		);
	});

	it('drops the "of N" clause when every live session is working', () => {
		expect(quitConfirmSentence({ live: 2, working: 2 }, 'Restarting')).toBe(
			'Agents are working in 2 sessions. Restarting terminates them — work in progress is lost.',
		);
	});

	it('says only what dies when nothing is working', () => {
		expect(quitConfirmSentence({ live: 3, working: 0 }, 'Quitting')).toBe(
			'Quitting terminates all 3 live sessions.',
		);
	});

	it('says "it" for a single session', () => {
		expect(quitConfirmSentence({ live: 1, working: 1 }, 'Quitting')).toBe(
			'An agent is working in 1 session. Quitting terminates it — work in progress is lost.',
		);
	});
});

describe('staleQuitSentence', () => {
	it('names what is live, not what is working', () => {
		expect(staleQuitSentence(3)).toBe(
			'qursor-core is not answering — 3 sessions may still be running. Quitting terminates them — work in progress may be lost.',
		);
	});

	it('says "it" for a single session', () => {
		expect(staleQuitSentence(1)).toBe(
			'qursor-core is not answering — 1 session may still be running. Quitting terminates it — work in progress may be lost.',
		);
	});
});

describe('keepOrStopSentence', () => {
	const stopAll = ' Stop all also ends footer shells and SSH tabs, and cannot be undone.';

	it('counts agent sessions and offers both ways out', () => {
		expect(keepOrStopSentence(3, false)).toBe(
			`3 agent sessions are still open. Leave them running in the background, or stop them all?${stopAll}`,
		);
	});

	it('is singular for one session', () => {
		expect(keepOrStopSentence(1, false)).toBe(
			`1 agent session is still open. Leave it running in the background, or stop it?${stopAll}`,
		);
	});

	it('says when qursor-core is not answering', () => {
		expect(keepOrStopSentence(2, true)).toBe(
			`qursor-core is not answering — 2 agent sessions may still be open. Leave them running in the background, or stop them all?${stopAll}`,
		);
	});
});

describe('restartSentence', () => {
	const ready =
		'Qursor IDE 0.2.0 is ready. Claude sessions pause and resume when you return to their tab; shells and other agents stop.';

	it('says what pauses and what stops when nothing is working', () => {
		expect(restartSentence('0.2.0', 0)).toBe(ready);
	});

	it('adds what is interrupted when sessions are working', () => {
		expect(restartSentence('0.2.0', 3)).toBe(
			`${ready} 3 sessions are working and will be interrupted.`,
		);
	});

	it('is singular for one working session', () => {
		expect(restartSentence('0.2.0', 1)).toBe(
			`${ready} 1 session is working and will be interrupted.`,
		);
	});
});
