import { useQueries } from '@tanstack/react-query';
import { invoke } from '@lib/tauri';
import { formatError } from '@lib/errors';
import type { ChatProvider, ChatChoice } from '@locus/types';
export const names = {
	codex: 'Codex',
	claude: 'Claude Code',
	opencode: 'OpenCode Go',
	antigravity: 'Antigravity',
};
export const providers: ChatProvider[] = ['codex', 'claude', 'opencode', 'antigravity'];
export function useChatCatalogs(projectId: string, folderPath?: string, active = true) {
	const catalogs = useQueries({
		queries: providers.map((id) => ({
			enabled: active && !!projectId,
			queryKey: ['unified-chat', projectId, id, folderPath],
			queryFn: async () => {
				try {
					return {
						models: await invoke<ChatChoice['models']>('chat_models', {
							projectId,
							folderPath,
							provider: id,
							requestId: crypto.randomUUID(),
						}),
						error: null,
					};
				} catch (error) {
					return { models: [], error: formatError(error) };
				}
			},
			staleTime: Infinity,
			gcTime: Infinity,
			networkMode: 'always' as const,
			retry: false,
			retryOnMount: false,
			refetchOnWindowFocus: false,
			refetchOnReconnect: false,
		})),
	});

	return catalogs;
}
