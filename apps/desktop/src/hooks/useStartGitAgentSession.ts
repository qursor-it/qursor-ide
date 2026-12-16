import { useCallback } from 'react';
import { useStartSession } from '@hooks/useStartSession';

/** F35, ADR-0169. Let the user review or edit the request before sending. */
export function useStartGitAgentSession(): (
	projectId: string,
	dir: string,
	title: string,
	prompt: string,
) => Promise<void> {
	const start = useStartSession();
	return useCallback(
		(projectId, dir, title, prompt) =>
			start(projectId, undefined, { checkoutPath: dir, draft: prompt, gitOrigin: { dir, title } }),
		[start],
	);
}
