import type { GitWorktree } from '@locus/types';
import { useCallback } from 'react';
import { useStartSession } from '@hooks/useStartSession';

/** F31 P4, ADR-0169. Keep the checkout attached to its project. */
export function useStartWorktreeSession(
	projectId: string,
): (worktree: GitWorktree) => Promise<void> {
	const start = useStartSession();
	return useCallback(
		(worktree) => start(projectId, undefined, { checkoutPath: worktree.path }),
		[projectId, start],
	);
}
