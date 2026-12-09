import type { AgentId, GitWorktree } from '@factorai/types';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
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
 * Failures propagate to the caller, which says them.
 */
export function useContinueSession(
	projectId: string,
	root: string,
): (sessionId: string, agent: AgentId) => Promise<void> {
	const navigate = useNavigate();
	const queryClient = useQueryClient();

	return useCallback(
		async (sourceId, agent) => {
			const h = await cmd.handoffSession(projectId, sourceId, agent);
			const store = useTerminalStore.getState();
			store.setLaunchAgent(h.sessionId, h.agent);
			store.setLaunch(h.sessionId, { prompt: h.prompt, cwd: h.cwd });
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
			void queryClient.invalidateQueries({ queryKey: queryKeys.sessions(projectId) });
			await navigate({
				to: '/projects/$projectId/sessions/$sessionId',
				params: { projectId, sessionId: h.sessionId },
			});
		},
		[navigate, queryClient, projectId, root],
	);
}
