import type { Project } from '@locus/types';
import { useWorktrees } from '@hooks/useWorktrees';
import { useConversations } from '@store/conversations';
import { Select, SelectTrigger, SelectItem, SelectContent } from '@locus/ui';
import { GitBranch } from 'lucide-react';
import { useEffect } from 'react';

export function CheckoutPicker({
	chatId,
	threadId,
	project,
}: {
	chatId: string;
	threadId: string;
	project: Project;
}) {
	const c = useConversations((s) => s.chats[chatId]);
	const worktrees = useWorktrees(project.id.startsWith('folder-') ? null : project.realPath);
	useEffect(() => {
		const state = useConversations.getState();
		if (state.chats[chatId]?.activeThread !== threadId)
			state.update(chatId, { activeThread: threadId });
	}, [chatId, threadId]);
	const thread = threadId === 'main' ? c : c?.delegates?.find((d) => d.id === threadId);
	if (!thread || !c) return null;
	const choices = worktrees.filter((w) => w.exists && !w.prunable && w.path !== project.realPath);
	const chosen = thread.checkoutPath === project.realPath ? undefined : thread.checkoutPath;
	if (!choices.length && !chosen) return null;
	const current = choices.find((w) => w.path === chosen);
	function select(path: string) {
		const state = useConversations.getState();
		const latest = state.chats[chatId];
		if (!latest || thread?.busy) return;
		const checkoutPath = path === 'default' ? undefined : path;
		state.update(
			chatId,
			threadId === 'main'
				? { checkoutPath }
				: {
						delegates: latest.delegates?.map((d) =>
							d.id === threadId ? { ...d, checkoutPath } : d,
						),
					},
		);
	}
	return (
		<Select value={chosen ?? 'default'} onValueChange={select} disabled={!!thread.busy}>
			<SelectTrigger
				aria-label="Working directory"
				title={chosen ?? project.realPath}
				className="h-7 w-auto min-w-0 max-w-48 gap-1 border-transparent bg-transparent px-2 text-xs"
			>
				<GitBranch className="size-3.5" />
				<span className="truncate">{chosen ? (current?.branch ?? chosen) : 'Project folder'}</span>
			</SelectTrigger>
			<SelectContent>
				<SelectItem value="default">Project folder</SelectItem>
				{choices.map((w) => (
					<SelectItem key={w.path} value={w.path}>
						{w.branch ?? w.path}
						<span className="ml-2 text-muted-foreground text-xs">{w.path}</span>
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
