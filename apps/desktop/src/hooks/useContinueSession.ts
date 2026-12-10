import type { AgentId, GitWorktree } from '@factorai/types';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { disposeTerminal, restartSession, startAgentSession } from '@components/terminal/Terminal';
import { waitForExit } from '@hooks/useDeleteSession';
import { checkoutContaining } from '@hooks/useWorktrees';
import { isWithin } from '@lib/paths';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';

/**
 * The branch checked out at exactly `path`, compared as paths (a trailing
 * separator, a Windows drive's case; ADR-0074), never a checkout around it.
 */
export function worktreeBranch(worktrees: readonly GitWorktree[], path: string): string | null {
	const w = checkoutContaining(worktrees, path);
	return w && isWithin(w.path, path) ? w.branch : null;
}

/**
 * Whether a hand-off moves the view to its target. One the user just chose
 * does; one waiting for a turn to end (ADR-0153) fires minutes later, so it
 * only does if the user is still on the source, and otherwise the row shows it.
 */
export function followsHandoff(deferred: boolean, hash: string, sourceId: string): boolean {
	return !deferred || (hash.split('?')[0] ?? '').endsWith(`/sessions/${sourceId}`);
}

/**
 * "Continue with…" (specs/05-features.md F53, ADR-0150): hand a session over to
 * another agent. The core renders the summary; this starts the target agent
 * with it as the first message, in the source's folder, and goes there. The
 * source session is not touched.
 *
 * The launch is parked the way `useStartReviewSession` parks a review's. A
 * worktree source pins the new session to the same checkout (F21); its branch
 * is read from the worktree list on demand rather than through `useWorktrees`,
 * which would put a 30s git poll under every sidebar row.
 *
 * **Back to an earlier agent** (ADR-0152), `resumed`: the target is that
 * agent's earlier session, in its own folder. Delivered means the core queued
 * the delta into its live process, so there is only somewhere to go. Otherwise
 * the core stopped it (or it was not running): the delta is parked as its next
 * spawn's first message, and the session is restarted once its old process has
 * exited, since a pooled terminal that already ran never spawns again by itself.
 *
 * **A wish that fires elsewhere** (ADR-0153, `deferred`): when the view does not
 * follow (see {@link followsHandoff}) no Terminal is mounted for the target, so
 * it is started in the background with `startAgentSession`, as a delegation is
 * (F50). No tab opens and nothing navigates; the sidebar row shows it.
 *
 * Failures propagate to the caller, which says them.
 */
export function useContinueSession(
	projectId: string,
	root: string,
): (sessionId: string, agent: AgentId, deferred?: boolean) => Promise<void> {
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	return useCallback(
		async (sourceId, agent, deferred = false) => {
			const h = await cmd.handoffSession(projectId, sourceId, agent);
			const store = useTerminalStore.getState();
			const follow = followsHandoff(deferred, window.location.hash, sourceId);
			const go = async () => {
				if (!follow) return;
				await navigate({
					to: '/projects/$projectId/sessions/$sessionId',
					params: { projectId, sessionId: h.sessionId },
				});
			};
			// No terminal is mounted for a target the view does not follow, so it
			// is started the way a delegation is: headless, the row shows it.
			const startInBackground = () =>
				startAgentSession(h.sessionId, {
					projectId,
					agent: h.agent,
					cwd: h.cwd,
					prompt: h.prompt,
				});
			if (h.resumed) {
				if (!h.delivered) {
					const live = store.bySession[h.sessionId];
					if (live) await waitForExit(live.terminalId);
					if (follow) {
						store.setLaunch(h.sessionId, { prompt: h.prompt, cwd: h.cwd });
						restartSession(h.sessionId);
					} else {
						// The pooled terminal still has its old PTY: it must go, or nothing
						// spawns. Its exit event may land after this; with no owner left it
						// marks nothing suspended.
						if (live) useTerminalStore.getState().removeByTerminal(live.terminalId);
						store.clearSuspended(h.sessionId);
						disposeTerminal(h.sessionId);
						startInBackground();
					}
				}
				await go();
				return;
			}
			if (follow) {
				store.setLaunchAgent(h.sessionId, h.agent);
				store.setLaunch(h.sessionId, { prompt: h.prompt, cwd: h.cwd });
			}
			if (h.worktree) {
				const worktrees = await queryClient
					.fetchQuery({
						queryKey: queryKeys.gitWorktrees(root),
						queryFn: () => cmd.gitWorktrees(root),
					})
					.catch(() => []);
				const branch = worktreeBranch(worktrees, h.worktree);
				store.pinWorktree(h.sessionId, h.worktree, branch);
				void cmd
					.setSessionWorktree(h.sessionId, root, h.worktree)
					.catch((e) => console.error('set_session_worktree failed', e));
			}
			if (!follow) startInBackground();
			void queryClient.invalidateQueries({ queryKey: queryKeys.sessions(projectId) });
			await go();
		},
		[navigate, queryClient, projectId, root],
	);
}
