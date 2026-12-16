import { GitOriginStrip } from '@components/session/GitOriginStrip';
import { useSidebarStore } from '@store/sidebarStore';
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useParams } from '@tanstack/react-router';
import { cmd } from '@lib/tauri';
import { queryKeys } from '@lib/queryKeys';
import { useFolderChats } from '@store/chatLaunch';
import { useConversations } from '@store/conversations';
import { ChatWorkspace } from '@components/chat/ChatDialog';
import {
	Button,
	IconButton,
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
	DialogFooter,
} from '@locus/ui';
import { CircleAlert, MessageSquare, Trash2, LoaderCircle, X } from 'lucide-react';

export function ConversationHost() {
	const { chatId, projectId } = useParams({ strict: false }) as {
		chatId?: string;
		projectId?: string;
	};
	const navigate = useNavigate();
	const { chats, open, load, ready, error } = useConversations();
	const projects = useQuery({
		queryKey: queryKeys.projects(),
		queryFn: () => cmd.listProjects(),
	}).data;
	const folders = useFolderChats((s) => s.folders);
	const [last, setLast] = useState<string>();
	useEffect(() => {
		if (projects) void load(projects);
	}, [load, projects]);
	useEffect(() => {
		if (!chatId || !projectId) {
			setLast(undefined);
			return;
		}
		if (!ready && !chats[chatId]) return;
		if (chats[chatId]?.projectId === projectId) {
			if (open.includes(chatId)) {
				setLast(chatId);
				return;
			}
			if (last !== chatId) {
				useConversations.getState().show(chatId);
				return;
			}
		}
		const next = open
			.slice()
			.reverse()
			.find((id) => chats[id]?.projectId === projectId);
		if (next)
			void navigate({
				to: '/projects/$projectId/chats/$chatId',
				params: { projectId, chatId: next },
				replace: true,
			});
		else if (projectId.startsWith('folder-')) void navigate({ to: '/', replace: true });
		else void navigate({ to: '/projects/$id', params: { id: projectId }, replace: true });
	}, [ready, chats, chatId, projectId, last, navigate, open]);
	return (
		<>
			{error && (
				<div
					role="alert"
					className="flex items-center justify-between bg-destructive/10 px-4 py-2 text-sm"
				>
					Chat history · {error}
					<IconButton
						aria-label="Dismiss history error"
						onClick={() => useConversations.setState({ error: undefined })}
					>
						<X />
					</IconButton>
				</div>
			)}
			{Object.values(chats)
				.filter((c) => open.includes(c.id) || c.busy)
				.map((c) => {
					const project =
						projects?.find((p) => p.id === c.projectId) ??
						folders.find((p) => p.id === c.projectId);
					const active = chatId === c.id && projectId === c.projectId;
					return project ? (
						<div
							key={c.id}
							hidden={!active}
							className={active ? 'flex h-full min-h-0 flex-col' : 'hidden'}
						>
							{active && <GitOriginStrip sessionId={c.id} />}
							<ChatWorkspace chatId={c.id} active={active} project={project} />
						</div>
					) : active ? (
						<p key={c.id} className="p-6">
							Project unavailable.
						</p>
					) : null;
				})}
		</>
	);
}

export function useProjectChats(projectId: string) {
	const chats = useConversations((s) => s.chats);
	return Object.values(chats)
		.filter((c) => c.projectId === projectId)
		.sort((a, b) => b.updatedAt - a.updatedAt);
}
export function ChatRows({ projectId, compact = false }: { projectId: string; compact?: boolean }) {
	const chats = useProjectChats(projectId);
	const { chatId } = useParams({ strict: false }) as { chatId?: string };
	const navigate = useNavigate();
	const [removing, remove] = useState<string>();
	const target = chats.find((c) => c.id === removing);
	if (!chats.length) return null;
	return (
		<div className={compact ? 'mb-1 space-y-0.5' : 'mb-4 space-y-1'}>
			{chats.map((c) => (
				<div
					key={c.id}
					className={`group/chat flex min-w-0 items-center rounded-lg hover:bg-secondary ${chatId === c.id ? 'bg-secondary' : ''}`}
				>
					<Button
						variant="ghost"
						className={`min-w-0 flex-1 justify-start gap-2 font-normal ${compact ? 'h-8 pl-8 text-xs' : 'h-10'}`}
						onClick={() => {
							useSidebarStore.setState({ projectsOpen: false });
							useConversations.getState().show(c.id);
							void navigate({
								to: '/projects/$projectId/chats/$chatId',
								params: { projectId, chatId: c.id },
							});
						}}
					>
						{c.waiting ? (
							<CircleAlert aria-label="Approval needed" className="size-4 text-usage-warn" />
						) : c.busy ? (
							<LoaderCircle aria-label="Working" className="size-4 animate-spin" />
						) : (
							<MessageSquare className="size-4" />
						)}
						<span className="truncate">{c.title}</span>
					</Button>
					<IconButton
						title="Delete chat"
						aria-label={`Delete chat ${c.title}`}
						disabled={c.busy}
						className="opacity-0 group-hover/chat:opacity-100 focus-visible:opacity-100"
						onClick={() => remove(c.id)}
					>
						<Trash2 />
					</IconButton>
				</div>
			))}
			<Dialog
				open={!!target}
				onOpenChange={(v) => {
					if (!v) remove(undefined);
				}}
			>
				<DialogContent>
					<DialogTitle>Delete chat?</DialogTitle>
					<DialogDescription>
						Remove “{target?.title}” and its delegated tasks from this device?
					</DialogDescription>
					<DialogFooter>
						<Button variant="outline" onClick={() => remove(undefined)}>
							Cancel
						</Button>
						<Button
							variant="destructive"
							disabled={target?.busy}
							onClick={() => {
								if (target) void useConversations.getState().remove(target.id);
								remove(undefined);
							}}
						>
							Delete chat
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
