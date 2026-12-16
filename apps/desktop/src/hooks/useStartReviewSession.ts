import type { AgentId, GhRepo, GitWorktree, PrDetail } from '@locus/types';
import { useStartSession } from '@hooks/useStartSession';
import { useCallback } from 'react';
import { useWorktrees } from '@hooks/useWorktrees';
import { buildPrReviewPrompt } from '@lib/prReviewPrompt';
import { usePrefsStore } from '@store/prefsStore';

/**
 * The linked checkout that has this pull request's head out, if any: the branch
 * `gh pr checkout` names (`pr/<n>`), or a HEAD at exactly the head commit. The
 * main checkout is never it — a review must not run where the human works.
 */
export function findPrWorktree(
	worktrees: readonly GitWorktree[],
	pr: Pick<PrDetail, 'number' | 'headRefOid'>,
): GitWorktree | undefined {
	return worktrees.find(
		(w) =>
			!w.isMain &&
			w.exists &&
			(w.branch === `pr/${pr.number}` || (w.head !== null && w.head === pr.headRefOid)),
	);
}

/** F31 P2, ADR-0169. The review brief remains a draft until Send. */
export function useStartReviewSession(
	projectId: string,
	root: string | null,
): (args: { pr: PrDetail; repo: GhRepo; agent?: AgentId }) => Promise<void> {
	const start = useStartSession();
	const worktrees = useWorktrees(root);

	return useCallback(
		async ({ pr, repo, agent }) => {
			const worktree = findPrWorktree(worktrees, pr);
			const cwd = worktree?.path;
			const prompt = buildPrReviewPrompt({
				pr,
				repo,
				checkedOut: Boolean(cwd),
				instructions: usePrefsStore.getState().prReviewInstructions,
			});
			await start(projectId, agent, { checkoutPath: cwd, draft: prompt });
		},
		[start, worktrees, projectId],
	);
}
