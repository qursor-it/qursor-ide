import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	CONFLICT_RETRY_MS,
	retryAfterConflict,
	runChosenHandoff,
	runPendingHandoff,
	usePendingHandoffStore,
} from './pendingHandoffStore';

const pending = () => usePendingHandoffStore.getState().pending;

describe('pending hand-off (F53, ADR-0153)', () => {
	beforeEach(() => usePendingHandoffStore.setState({ pending: {} }));

	it('waits while the agent works', async () => {
		usePendingHandoffStore.getState().set('s1', 'codex');
		const run = vi.fn(async () => undefined);
		expect(await runPendingHandoff('s1', 'working', run)).toBe(false);
		expect(run).not.toHaveBeenCalled();
		expect(pending().s1).toBe('codex');
	});

	it.each(['waiting_input', 'stopped', undefined] as const)('fires once on %s', async (status) => {
		usePendingHandoffStore.getState().set('s1', 'codex');
		const run = vi.fn(async () => undefined);
		expect(await runPendingHandoff('s1', status, run)).toBe(true);
		expect(await runPendingHandoff('s1', status, run)).toBe(false);
		expect(run).toHaveBeenCalledTimes(1);
		expect(run).toHaveBeenCalledWith('codex');
		expect(pending().s1).toBeUndefined();
	});

	it('keeps waiting after a Conflict, and throws it to be shown', async () => {
		usePendingHandoffStore.getState().set('s1', 'claude');
		const err = { kind: 'Conflict', message: 'the target is busy' };
		await expect(
			runPendingHandoff('s1', 'waiting_input', async () => {
				throw err;
			}),
		).rejects.toBe(err);
		expect(pending().s1).toBe('claude');
	});

	describe('a choice made at the turn end (F53)', () => {
		const conflict = { kind: 'Conflict', message: 'Claude Code is still working' };

		it('waits when the core refuses it with a Conflict', async () => {
			await expect(
				runChosenHandoff('s1', 'codex', async () => {
					throw conflict;
				}),
			).rejects.toBe(conflict);
			expect(pending().s1).toBe('codex');
		});

		it('does not replace another wish', async () => {
			usePendingHandoffStore.getState().set('s1', 'opencode');
			await expect(
				runChosenHandoff('s1', 'codex', async () => {
					throw conflict;
				}),
			).rejects.toBe(conflict);
			expect(pending().s1).toBe('opencode');
		});

		it('keeps nothing on another error or on success', async () => {
			const other = { kind: 'InvalidInput', message: 'no transcript' };
			await expect(
				runChosenHandoff('s1', 'codex', async () => {
					throw other;
				}),
			).rejects.toBe(other);
			await runChosenHandoff('s1', 'codex', async () => undefined);
			expect(pending().s1).toBeUndefined();
		});
	});

	describe('retry after a Conflict', () => {
		beforeEach(() => vi.useFakeTimers());
		afterEach(() => vi.useRealTimers());

		it('retries in 15 s while the wish is pending', () => {
			usePendingHandoffStore.getState().set('s1', 'codex');
			const retry = vi.fn();
			retryAfterConflict('s1', retry);
			vi.advanceTimersByTime(CONFLICT_RETRY_MS - 1);
			expect(retry).not.toHaveBeenCalled();
			vi.advanceTimersByTime(1);
			expect(retry).toHaveBeenCalledTimes(1);
		});

		it('does not retry a cancelled wish', () => {
			usePendingHandoffStore.getState().set('s1', 'codex');
			const retry = vi.fn();
			retryAfterConflict('s1', retry);
			usePendingHandoffStore.getState().cancel('s1');
			vi.advanceTimersByTime(CONFLICT_RETRY_MS);
			expect(retry).not.toHaveBeenCalled();
		});

		it('does not retry once cleared', () => {
			usePendingHandoffStore.getState().set('s1', 'codex');
			const retry = vi.fn();
			retryAfterConflict('s1', retry)();
			vi.advanceTimersByTime(CONFLICT_RETRY_MS);
			expect(retry).not.toHaveBeenCalled();
		});
	});

	it('clears on any other error and throws it', async () => {
		usePendingHandoffStore.getState().set('s1', 'claude');
		const err = { kind: 'InvalidInput', message: 'no transcript' };
		await expect(
			runPendingHandoff('s1', 'stopped', async () => {
				throw err;
			}),
		).rejects.toBe(err);
		expect(pending().s1).toBeUndefined();
	});

	it('cancel drops it', async () => {
		usePendingHandoffStore.getState().set('s1', 'codex');
		usePendingHandoffStore.getState().cancel('s1');
		const run = vi.fn(async () => undefined);
		expect(await runPendingHandoff('s1', 'waiting_input', run)).toBe(false);
		expect(run).not.toHaveBeenCalled();
	});
});
