import type { AgentId } from '@locus/types';
import { useNavigate } from '@tanstack/react-router';
import { useCallback } from 'react';
import { useConversations } from '@store/conversations';
import { useGitModeStore } from '@store/gitModeStore';

export function useStartSession() {
	const navigate = useNavigate();
	return useCallback(
		async (
			projectId: string,
			agent?: AgentId,
			seed?: { checkoutPath?: string; draft?: string; gitOrigin?: { dir: string; title: string } },
		) => {
			const chatId = useConversations
				.getState()
				.create(projectId, agent ? { provider: agent, model: '', effort: '' } : undefined);
			if (seed) {
				const { gitOrigin, ...patch } = seed;
				useConversations.getState().update(chatId, patch);
				if (gitOrigin) useGitModeStore.getState().setOrigin(chatId, gitOrigin);
			}
			useGitModeStore.getState().setMode('sessions');
			await navigate({ to: '/projects/$projectId/chats/$chatId', params: { projectId, chatId } });
		},
		[navigate],
	);
}
