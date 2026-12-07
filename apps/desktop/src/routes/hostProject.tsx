import type { TerminalStatusDto } from '@factorai/types';
import { Button } from '@factorai/ui';
import { useQuery } from '@tanstack/react-query';
import { createRoute } from '@tanstack/react-router';
import { FolderOpen, ServerOff } from 'lucide-react';
import { useState } from 'react';
import { AgentMark } from '@components/layout/AgentMark';
import { EmptyHero } from '@components/layout/EmptyHero';
import { useHostProjects } from '@components/layout/HostProjects';
import { NewHostAgentDialog } from '@components/servers/HostAgents';
import { useHostStatus } from '@hooks/useCoreStatus';
import { agentName } from '@lib/agents';
import { peekCoreClient } from '@lib/core/client';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useGitModeStore } from '@store/gitModeStore';
import { useServerStore } from '@store/serverStore';
import { rootRoute } from './__root';

/** A project on a host (ADR-0136). Its agents run in core tabs in Server mode;
 *  this page lists them and starts new ones. */
function HostProjectView() {
	const { serverId, hostProjectId } = hostProjectRoute.useParams();
	const book = useQuery({ queryKey: queryKeys.servers(), queryFn: () => cmd.listServers() });
	const server = book.data?.servers.find((s) => s.id === serverId) ?? null;
	const status = useHostStatus(serverId);
	const project = useHostProjects(serverId).data?.find((p) => p.id === hostProjectId);
	const tabs = useServerStore((s) => s.tabs);
	const [starting, setStarting] = useState(false);
	const agents = useQuery({
		queryKey: queryKeys.hostAgents(serverId),
		enabled: status?.state === 'connected',
		refetchInterval: 3_000,
		queryFn: async () => {
			const host = peekCoreClient(serverId);
			if (!host) throw new Error('not connected');
			return host.request<TerminalStatusDto[]>('terminal.list');
		},
	});
	const name = server?.name ?? 'the server';
	if (status?.state !== 'connected' || !project) {
		return (
			<EmptyHero
				icon={<ServerOff />}
				title={`Not connected to ${name}`}
				description="Open the server's core in Server mode to see this project. Qursor never connects by itself."
			/>
		);
	}
	const mine = (agents.data ?? []).filter(
		(t) => t.kind === 'agent' && t.projectId === hostProjectId && t.sessionId,
	);
	const show = (t: TerminalStatusDto) => {
		const open = tabs.find(
			(x) => x.serverId === serverId && x.hostSession?.sessionId === t.sessionId,
		);
		if (open) useServerStore.getState().activate(open.key);
		else if (t.sessionId) {
			useServerStore.getState().open(serverId, undefined, 'core', {
				sessionId: t.sessionId,
				projectId: t.projectId,
				agent: t.agent ?? 'claude',
				cwd: t.cwd,
			});
		}
		useGitModeStore.getState().setMode('servers');
	};
	return (
		<div className="flex h-full flex-col" data-testid="host-project-view">
			<EmptyHero
				icon={<FolderOpen />}
				title={project.displayName}
				description={`${name} · ${project.realPath}`}
				action={
					<div className="flex flex-col items-center gap-3">
						{mine.length > 0 && (
							<ul className="flex flex-col gap-1">
								{mine.map((t) => (
									<li key={t.id}>
										<Button
											variant="ghost"
											data-testid="host-project-agent"
											onClick={() => show(t)}
										>
											{t.agent && <AgentMark agent={t.agent} className="size-3.5" />}
											{agentName(t.agent)} · {t.status}
										</Button>
									</li>
								))}
							</ul>
						)}
						<Button onClick={() => setStarting(true)}>New agent session</Button>
					</div>
				}
			/>
			<NewHostAgentDialog
				key={starting ? 'open' : 'closed'}
				server={starting ? server : null}
				initialPath={project.realPath}
				onClose={() => setStarting(false)}
			/>
		</div>
	);
}

// The params are not `id` or `projectId`: `useActiveProject` reads those, and
// every panel that reads this computer's disk goes through it (ADR-0136).
export const hostProjectRoute = createRoute({
	getParentRoute: () => rootRoute,
	path: '/hosts/$serverId/projects/$hostProjectId',
	component: HostProjectView,
});
