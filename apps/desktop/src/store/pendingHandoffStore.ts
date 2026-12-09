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
 * as waiting) puts it back for the next change, unless another was chosen
 * meanwhile; any other error clears it and is thrown for the caller to show.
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
	}
	return true;
}
