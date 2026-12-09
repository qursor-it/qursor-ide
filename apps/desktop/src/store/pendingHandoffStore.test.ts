import { beforeEach, describe, expect, it, vi } from 'vitest';
import { runPendingHandoff, usePendingHandoffStore } from './pendingHandoffStore';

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

	it('keeps waiting after a Conflict', async () => {
		usePendingHandoffStore.getState().set('s1', 'claude');
		const run = vi.fn(async () => {
			throw { kind: 'Conflict', message: 'permission prompt' };
		});
		expect(await runPendingHandoff('s1', 'waiting_input', run)).toBe(true);
		expect(pending().s1).toBe('claude');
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
