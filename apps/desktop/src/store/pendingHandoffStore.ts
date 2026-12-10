import type { AgentId, TerminalStatus } from '@factorai/types';
import { isAppError } from '@lib/errors';
import { create } from 'zustand';

/**
 * "Continue with <Agent> when this turn ends" (specs/05-features.md F53,
 * ADR-0153): the agent a working session hands over to once its turn ends.
 *
 * In memory only, on purpose: an app restart drops the wish, and nothing times
 * it out.
 */
interface PendingHandoffState {
	/** By source session id. */
	pending: Record<string, AgentId>;
	set: (sessionId: string, agent: AgentId) => void;
	cancel: (sessionId: string) => void;
}

export const usePendingHandoffStore = create<PendingHandoffState>()((set) => ({
	pending: {},
	set: (sessionId, agent) => set((s) => ({ pending: { ...s.pending, [sessionId]: agent } })),
	cancel: (sessionId) =>
		set((s) => {
			const { [sessionId]: _gone, ...rest } = s.pending;
			return { pending: rest };
		}),
}));

/** The turn is over: the agent waits for input, or its process is gone. */
export function turnEnded(status: TerminalStatus | undefined): boolean {
	return status === undefined || status === 'waiting_input' || status === 'stopped';
}

/**
 * Run the hand-off waiting on `sessionId` if `status` ends its turn, once: the
 * entry is taken before the call. A `Conflict` (a permission prompt also reads
 * as waiting, or the earlier session it goes back to is busy) puts it back,
 * unless another was chosen meanwhile, and is thrown too, so the row says why
 * and retries (`retryAfterConflict`); any other error clears it and is thrown.
 * Resolves `false` when nothing was waiting or the turn has not ended.
 */
export async function runPendingHandoff(
	sessionId: string,
	status: TerminalStatus | undefined,
	run: (agent: AgentId) => Promise<void>,
): Promise<boolean> {
	const store = usePendingHandoffStore.getState();
	const agent = store.pending[sessionId];
	if (!agent || !turnEnded(status)) return false;
	store.cancel(sessionId);
	try {
		await run(agent);
	} catch (e) {
		if (!isAppError(e) || e.kind !== 'Conflict') throw e;
		const now = usePendingHandoffStore.getState();
		if (!now.pending[sessionId]) now.set(sessionId, agent);
		throw e;
	}
	return true;
}

/**
 * A hand-off chosen now, at a turn's end. The core may still refuse it with
 * `Conflict` (Claude's background work, an open request, a busy target), which
 * the renderer cannot see: the choice then waits like one made mid-turn, unless
 * another is already waiting, and the error is thrown so the row says why.
 */
export async function runChosenHandoff(
	sessionId: string,
	agent: AgentId,
	run: (agent: AgentId) => Promise<void>,
): Promise<void> {
	try {
		await run(agent);
	} catch (e) {
		const store = usePendingHandoffStore.getState();
		if (isAppError(e) && e.kind === 'Conflict' && !store.pending[sessionId]) {
			store.set(sessionId, agent);
		}
		throw e;
	}
}

export const CONFLICT_RETRY_MS = 15_000;

/**
 * After a `Conflict`, try again in 15 s if the wish is still there: the cause is
 * often the target, which no status change of the source will report. Returns
 * the clear, for the caller's cancel, success or unmount.
 */
export function retryAfterConflict(sessionId: string, retry: () => void): () => void {
	const timer = setTimeout(() => {
		if (usePendingHandoffStore.getState().pending[sessionId]) retry();
	}, CONFLICT_RETRY_MS);
	return () => clearTimeout(timer);
}
