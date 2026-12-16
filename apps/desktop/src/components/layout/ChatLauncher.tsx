import {
	Button,
	Dialog,
	DialogContent,
	DialogHeader,
	DialogTitle,
	DialogDescription,
	Input,
} from '@locus/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useState } from 'react';
import { FolderOpen, FolderPlus, Search, Check } from 'lucide-react';
import type { AgentId, Project } from '@locus/types';
import { cmd, pickFolder } from '@lib/tauri';
import { queryKeys } from '@lib/queryKeys';
import { agentName } from '@lib/agents';
import { formatError } from '@lib/errors';
import { useInstalledAgents } from '@hooks/useInstalledAgents';
import { useStartSession } from '@hooks/useStartSession';
import { useActiveProject } from '@hooks/useActiveProject';
import { useChatLaunch, useFolderChats, folderChat } from '@store/chatLaunch';
import { useTerminalStore } from '@store/terminalStore';
import { useGitModeStore } from '@store/gitModeStore';
import { ProjectIcon } from './ProjectIcon';
import { ChatDialog } from '@components/chat/ChatDialog';
import { AgentMark } from './AgentMark';
export function ChatLauncher() {
	const { target, hide } = useChatLaunch();
	return target === undefined ? null : <Picker initial={target} hide={hide} />;
}
function Picker({ initial, hide }: { initial: Project | null; hide: () => void }) {
	const { project } = useActiveProject();
	const projects =
		useQuery({ queryKey: queryKeys.projects(), queryFn: () => cmd.listProjects() }).data ?? [];
	const agents = useInstalledAgents();
	const [selected, select] = useState<Project | undefined>(initial ?? project);
	const [conversation, openChat] = useState<Project>();
	const [query, filter] = useState('');
	const [busy, lock] = useState(false);
	const [error, fail] = useState('');
	const client = useQueryClient();
	const start = useStartSession();
	const navigate = useNavigate();
	const folders = useFolderChats((s) => s.folders);
	const shown = projects.filter(
		(p) =>
			!p.missing &&
			p.realPath &&
			`${p.displayName} ${p.realPath}`.toLowerCase().includes(query.trim().toLowerCase()),
	);
	const choice =
		initial ??
		(query.trim()
			? (shown.find((p) => p.id === selected?.id) ?? shown[0])
			: selected?.missing
				? shown[0]
				: (selected ?? shown[0]));
	async function perform(action: () => Promise<void>) {
		if (busy) return;
		lock(true);
		fail('');
		try {
			await action();
		} catch (e) {
			fail(formatError(e));
		} finally {
			lock(false);
		}
	}
	async function pick(once: boolean) {
		const path = await pickFolder(once ? 'Open folder once' : 'Add project folder');
		if (!path) return;
		const p = once
			? (folders.find((f) => f.realPath === path) ?? folderChat(path))
			: await cmd.addProject(path);
		if (!once)
			await Promise.all(
				[queryKeys.projects(), queryKeys.sidebar()].map((queryKey) =>
					client.invalidateQueries({ queryKey }),
				),
			);
		select(p);
		filter('');
	}
	async function launch(p: Project, a: AgentId) {
		if (p.id.startsWith('folder-')) {
			useFolderChats.getState().remember(p);
			const sessionId = crypto.randomUUID();
			useTerminalStore.getState().setLaunchAgent(sessionId, a);
			await navigate({
				to: '/projects/$projectId/sessions/$sessionId',
				params: { projectId: p.id, sessionId },
			});
		} else await start(p.id, a);
		useGitModeStore.getState().setMode('sessions');
		hide();
	}
	if (conversation) return <ChatDialog project={conversation} close={hide} />;
	return (
		<Dialog
			open
			onOpenChange={(v) => {
				if (!v && !busy) hide();
			}}
		>
			<DialogContent className="max-h-[90vh] overflow-auto">
				<DialogHeader>
					<DialogTitle>{initial ? `New chat in ${initial.displayName}` : 'New chat'}</DialogTitle>
					<DialogDescription>
						{initial ? initial.realPath : 'Choose a project or a folder and an installed agent.'}
					</DialogDescription>
				</DialogHeader>
				{!initial && (
					<>
						<div className="flex items-center gap-2">
							<Search className="size-4" />
							<Input
								autoFocus
								placeholder="Find a project or path…"
								value={query}
								onChange={(e) => filter(e.target.value)}
							/>
						</div>
						<div className="max-h-60 overflow-auto">
							{shown.map((p) => (
								<Button
									key={p.id}
									disabled={busy}
									variant="ghost"
									className="h-auto w-full justify-start py-2 text-left aria-pressed:bg-secondary"
									aria-pressed={p.id === choice?.id}
									onClick={() => select(p)}
								>
									<ProjectIcon name={p.displayName} size={22} />
									<span className="min-w-0 flex-1 truncate">
										{p.displayName}
										<small className="block truncate text-muted-foreground">{p.realPath}</small>
									</span>
									{p.id === choice?.id && <Check />}
								</Button>
							))}
							{!shown.length && <p>No matching projects.</p>}
						</div>
						<div className="flex gap-2">
							<Button
								disabled={busy}
								variant="outline"
								onClick={() => void perform(() => pick(true))}
							>
								<FolderOpen />
								Open folder once
							</Button>
							<Button
								disabled={busy}
								variant="outline"
								onClick={() => void perform(() => pick(false))}
							>
								<FolderPlus />
								Add folder
							</Button>
						</div>
					</>
				)}
				{choice && (
					<div className="break-all text-sm">
						<b>{choice.displayName}</b>
						{choice.id.startsWith('folder-') && (
							<p>Folder only · {choice.realPath} · Not saved to Projects</p>
						)}
					</div>
				)}
				<div className="flex flex-wrap gap-2">
					{choice && !choice.missing && !choice.id.startsWith('folder-') && (
						<Button disabled={busy} onClick={() => openChat(choice)}>
							Unified chat <span className="text-xs opacity-80">Preview</span>
						</Button>
					)}
					{agents.map((a) => (
						<Button
							key={a}
							disabled={busy || !choice || choice.missing}
							variant="outline"
							onClick={() => choice && void perform(() => launch(choice, a))}
						>
							<AgentMark agent={a} />
							{agentName(a)}
						</Button>
					))}
					{!agents.length && <p>Install an agent in Settings to start a chat.</p>}
				</div>
				{error && (
					<p role="alert" className="text-destructive">
						{error}
					</p>
				)}
			</DialogContent>
		</Dialog>
	);
}
