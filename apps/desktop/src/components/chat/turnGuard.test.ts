import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { turnGuard } from './turnGuard';
beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});
it('recovers a hung provider after 90s of silence, including after a chunk', async () => {
	const cancel = vi.fn();
	const guard = turnGuard(cancel);
	vi.advanceTimersByTime(80000);
	guard.activity();
	vi.advanceTimersByTime(89999);
	expect(cancel).not.toHaveBeenCalled();
	vi.advanceTimersByTime(1);
	await expect(guard.interrupted).rejects.toThrow('90 seconds');
	guard.stop();
	guard.activity();
	vi.runAllTimers();
	expect(cancel).toHaveBeenCalledTimes(1);
});
it('allows time for approvals, then resumes idle detection', async () => {
	const guard = turnGuard(vi.fn());
	guard.activity(true);
	vi.advanceTimersByTime(180000);
	expect(guard.closed).toBe(false);
	guard.activity();
	vi.advanceTimersByTime(90000);
	await expect(guard.interrupted).rejects.toThrow('90 seconds');
});
it('keeps an absolute limit even while waiting for an approval', async () => {
	const guard = turnGuard(vi.fn());
	guard.activity(true);
	vi.advanceTimersByTime(600000);
	await expect(guard.interrupted).rejects.toThrow('10 minutes');
});
it('never cancels a finished turn', () => {
	const cancel = vi.fn();
	const guard = turnGuard(cancel);
	guard.dispose();
	vi.runAllTimers();
	guard.stop();
	expect(cancel).not.toHaveBeenCalled();
});
