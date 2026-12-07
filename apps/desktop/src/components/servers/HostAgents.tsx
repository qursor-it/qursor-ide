import type { AgentId, Project, Server, TerminalStatusDto } from '@factorai/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	Input,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from '@factorai/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowUp, Folder } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { AgentMark } from '@components/layout/AgentMark';
import { allowStart } from '@components/servers/ServerTerminal';
import { join, parent } from '@components/servers/SftpPanel';
import { disposeTerminal } from '@components/terminal/Terminal';
import { agentName } from '@lib/agents';
import { coreClient, dropCoreClient, peekCoreClient } from '@lib/core/client';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useGitModeStore } from '@store/gitModeStore';
import { type ServerTab, useServerStore } from '@store/serverStore';

/** The agents a host can run in this slice (ADR-0136). */
const HOST_AGENTS: AgentId[] = ['claude', 'codex'];

/** A dialog's connection is dropped unless a core tab of the server uses it. */
function releaseUnused(serverId: string | undefined): void {
	if (!serverId) return;
	const used = useServerStore
		.getState()
		.tabs.some((t) => t.serverId === serverId && t.via === 'core');
	if (!used) dropCoreClient(serverId);
}

const folderName = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

/** "New agent session…" on a host (ADR-0136): the folder is added to the
 *  host's own projects, then the agent starts in a tab on the host's core. */
export function NewHostAgentDialog({
	server,
	initialPath = '',
	onClose,
}: {
	server: Server | null;
	initialPath?: string;
	onClose: () => void;
}) {
	const qc = useQueryClient();
	const [agent, setAgent] = useState<AgentId>('claude');
	const [path, setPath] = useState(initialPath);
	// The folder being browsed; null until the human presses Browse (ADR-0138).
	const [browsing, setBrowsing] = useState<string | null>(null);
	const listing = useQuery({
		queryKey: ['sftp', server?.id, browsing],
		enabled: server !== null && browsing !== null,
		queryFn: () => cmd.sftpList(server?.id ?? '', browsing ?? ''),
		// A typo should say so at once, not after three retries.
		retry: false,
	});
	const list = useRef<HTMLUListElement>(null);
	const stepped = useRef(false);
	const shownPath = listing.data?.path;
	// Each step replaces the rows, and the focus with them: keep it in the list.
	useEffect(() => {
		if (shownPath !== undefined && stepped.current) list.current?.querySelector('button')?.focus();
	}, [shownPath]);
	const go = (dir: string) => {
		stepped.current = true;
		setPath(dir);
		setBrowsing(dir);
	};
	const close = () => {
		releaseUnused(server?.id);
		onClose();
	};
	const start = useMutation({
		mutationFn: async (s: Server) => {
			const host = coreClient(s.id);
			const project = await host.request<Project>('project.add', { path: path.trim() });
			const sessionId = await host.request<string>('session.start', {
				projectId: project.id,
				agent,
			});
			const key = useServerStore.getState().open(s.id, undefined, 'core', {
				sessionId,
				projectId: project.id,
				agent,
				cwd: project.realPath,
			});
			allowStart(key);
			// The agent spawns when its tab mounts, and tabs mount only in Server mode.
			useGitModeStore.getState().setMode('servers');
			void qc.invalidateQueries({ queryKey: queryKeys.hostProjects(s.id) });
		},
		onSuccess: close,
	});
	return (
		<Dialog
			open={server !== null}
			onOpenChange={(o) => {
				if (o) return;
				start.reset();
				close();
			}}
		>
			<DialogContent data-testid="host-agent-dialog">
				<DialogHeader>
					<DialogTitle>New agent session on {server?.name}</DialogTitle>
					<DialogDescription>
						The agent runs on the server and keeps running when you close the tab or quit. Log in to
						it in its terminal the first time.
					</DialogDescription>
				</DialogHeader>
				<form
					className="flex flex-col gap-3"
					onSubmit={(e) => {
						e.preventDefault();
						if (server && path.trim()) start.mutate(server);
					}}
				>
					<Input
						aria-label="Folder on the server"
						data-testid="host-agent-path"
						placeholder={server?.startDir ?? '/home/you/project'}
						value={path}
						onChange={(e) => setPath(e.target.value)}
						autoFocus
					/>
					<Button
						type="button"
						variant="outline"
						data-testid="host-agent-browse"
						onClick={() => {
							const dir = path.trim() || server?.startDir || '';
							// The same folder again asks again: after an error, Browse is the retry.
							if (dir === browsing) void listing.refetch();
							else setBrowsing(dir);
						}}
					>
						Browse
					</Button>
					{browsing !== null &&
						(listing.error ? (
							<p className="text-sm text-destructive">{formatError(listing.error)}</p>
						) : !listing.data ? (
							<p className="text-sm text-muted-foreground">Asking the server…</p>
						) : (
							<ul
								ref={list}
								className="flex max-h-48 flex-col overflow-y-auto"
								data-testid="host-agent-folders"
							>
								{listing.data.path !== '/' && (
									<li>
										<Button
											type="button"
											variant="ghost"
											className="w-full justify-start gap-2"
											onClick={() => listing.data && go(parent(listing.data.path))}
										>
											<ArrowUp className="size-3.5" />
											..
										</Button>
									</li>
								)}
								{listing.data.entries
									// A link to a folder reads as a link; one to a file fails to list, which says so.
									.filter((e) => e.isDir || e.isSymlink)
									.map((e) => (
										<li key={e.name}>
											<Button
												type="button"
												variant="ghost"
												className="w-full justify-start gap-2"
												data-testid="host-agent-folder"
												onClick={() => listing.data && go(join(listing.data.path, e.name))}
											>
												<Folder className="size-3.5" />
												<span className="truncate">{e.name}</span>
											</Button>
										</li>
									))}
								{listing.data.truncated && (
									<li className="px-3 py-1 text-xs text-muted-foreground">
										Only the first entries are shown.
									</li>
								)}
							</ul>
						))}
					<Select value={agent} onValueChange={(v) => setAgent(v as AgentId)}>
						<SelectTrigger aria-label="Agent" data-testid="host-agent-select">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{HOST_AGENTS.map((a) => (
								<SelectItem key={a} value={a}>
									{agentName(a)}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					{start.error && <p className="text-sm text-destructive">{formatError(start.error)}</p>}
					<DialogFooter>
						<Button type="button" variant="outline" onClick={close}>
							Cancel
						</Button>
						<Button type="submit" disabled={!path.trim() || start.isPending}>
							Start
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

/** "Sessions on this server…" (ADR-0136): the host's agents with no tab here. */
export function HostSessionsDialog({
	server,
	onClose,
}: {
	server: Server | null;
	onClose: () => void;
}) {
	const tabs = useServerStore((s) => s.tabs);
	const close = () => {
		releaseUnused(server?.id);
		onClose();
	};
	const list = useQuery({
		queryKey: ['host-sessions', server?.id],
		enabled: server !== null,
		queryFn: () => coreClient(server?.id ?? '').request<TerminalStatusDto[]>('terminal.list'),
	});
	const shown = new Set(
		tabs.filter((t) => t.serverId === server?.id).flatMap((t) => [t.key, t.hostSession?.sessionId]),
	);
	const agents = (list.data ?? []).filter(
		(t) =>
			t.kind === 'agent' &&
			t.sessionId !== null &&
			!shown.has(t.sessionId) &&
			!(t.clientKey !== null && shown.has(t.clientKey)),
	);
	const openTab = (t: TerminalStatusDto) => {
		if (!server || !t.sessionId) return;
		useServerStore.getState().open(server.id, undefined, 'core', {
			sessionId: t.sessionId,
			projectId: t.projectId,
			agent: t.agent ?? 'claude',
			cwd: t.cwd,
		});
		close();
	};
	return (
		<Dialog open={server !== null} onOpenChange={(o) => !o && close()}>
			<DialogContent data-testid="host-sessions-dialog">
				<DialogHeader>
					<DialogTitle>Sessions on {server?.name}</DialogTitle>
					<DialogDescription>Agents running on the server with no tab open here.</DialogDescription>
				</DialogHeader>
				{list.error ? (
					<p className="text-sm text-destructive">{formatError(list.error)}</p>
				) : list.isPending ? (
					<p className="text-sm text-muted-foreground">Asking the server…</p>
				) : agents.length === 0 ? (
					<p className="text-sm text-muted-foreground">No other agent is running there.</p>
				) : (
					<ul className="flex flex-col gap-1">
						{agents.map((t) => (
							<li key={t.id}>
								<Button
									variant="ghost"
									className="w-full justify-start gap-2"
									data-testid="host-session"
									onClick={() => openTab(t)}
								>
									{t.agent && <AgentMark agent={t.agent} className="size-3.5" />}
									<span className="truncate">{folderName(t.cwd)}</span>
									<span className="truncate font-mono text-xs text-muted-foreground">{t.cwd}</span>
								</Button>
							</li>
						))}
					</ul>
				)}
			</DialogContent>
		</Dialog>
	);
}

/** "End session" on a host agent tab: the agent stops on the server, which
 *  closing the tab never does (ADR-0136). */
export function EndHostSessionDialog({
	tab,
	serverName,
	onClose,
}: {
	tab: ServerTab | null;
	serverName: string;
	onClose: () => void;
}) {
	const end = useMutation({
		mutationFn: async (t: ServerTab) => {
			const host = peekCoreClient(t.serverId);
			if (host?.status().state !== 'connected') {
				throw new Error(`${serverName} is not connected; reconnect, then end the session.`);
			}
			const running = await host.request<TerminalStatusDto[]>('terminal.list');
			const live = running.find(
				(r) =>
					r.clientKey === t.key || (r.kind === 'agent' && r.sessionId === t.hostSession?.sessionId),
			);
			if (live) await host.request('terminal.kill', { id: live.id });
			disposeTerminal(t.key);
			useServerStore.getState().close(t.key);
		},
		onSuccess: onClose,
	});
	const agent = tab?.hostSession ? agentName(tab.hostSession.agent) : 'the agent';
	return (
		<Dialog open={tab !== null} onOpenChange={(o) => !o && onClose()}>
			<DialogContent data-testid="end-host-session-dialog">
				<DialogHeader>
					<DialogTitle>End this session on {serverName}?</DialogTitle>
					<DialogDescription>
						{agent} stops on the server, with anything it is doing. This cannot be undone. To keep
						it running, close the tab instead.
					</DialogDescription>
				</DialogHeader>
				{end.error && <p className="text-sm text-destructive">{formatError(end.error)}</p>}
				<DialogFooter>
					<Button variant="outline" onClick={onClose}>
						Cancel
					</Button>
					<Button
						variant="destructive"
						data-testid="end-host-session"
						onClick={() => tab && end.mutate(tab)}
					>
						End session
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
