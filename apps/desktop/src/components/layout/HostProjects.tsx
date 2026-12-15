import { useSidebarStore } from '@store/sidebarStore';
import type { Project, Server } from '@locus/types';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ProjectIcon } from '@components/layout/ProjectIcon';
import { SidebarSectionHeader } from '@components/layout/SidebarParts';
import { useHostStatus } from '@hooks/useCoreStatus';
import { peekCoreClient } from '@lib/core/client';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useServerStore } from '@store/serverStore';

const POLL_MS = 3_000;

/** A host's projects, while the human keeps it connected (ADR-0132): this
 *  never opens a connection, it only asks one that a core tab already has. */
export function useHostProjects(serverId: string) {
	const status = useHostStatus(serverId);
	return useQuery({
		queryKey: queryKeys.hostProjects(serverId),
		enabled: status?.state === 'connected',
		refetchInterval: POLL_MS,
		queryFn: async () => {
			const host = peekCoreClient(serverId);
			if (!host) throw new Error('not connected');
			return host.request<Project[]>('project.list');
		},
	});
}

function HostSection({ server, term }: { server: Server; term: string }) {
	const status = useHostStatus(server.id);
	const projects = useHostProjects(server.id);
	const q = term.trim().toLowerCase();
	const shown = (projects.data ?? []).filter((p) => !q || p.displayName.toLowerCase().includes(q));
	// A disabled query keeps its cache: the status, not the data, says connected.
	if (status?.state !== 'connected' || shown.length === 0) return null;
	return (
		<section data-testid="host-projects" data-server={server.name} className="mt-3">
			<SidebarSectionHeader title={server.name} />
			<ul>
				{shown.map((p) => (
					<li key={p.id}>
						<Link
							to="/hosts/$serverId/projects/$hostProjectId"
							params={{ serverId: server.id, hostProjectId: p.id }}
							draggable={false}
							title={`${p.realPath} on ${server.name}`}
							data-testid="host-project"
							onClick={() => useSidebarStore.setState({ projectsOpen: false })}
							className="flex min-w-0 items-center gap-2 rounded-md px-3 py-2 text-muted-foreground text-sm hover:text-foreground [&.active]:bg-secondary [&.active]:text-foreground"
						>
							<ProjectIcon name={p.displayName} size={16} />
							<span className="min-w-0 flex-1 truncate">{p.displayName}</span>
						</Link>
					</li>
				))}
			</ul>
		</section>
	);
}

/** One section per host with a core tab in this window (ADR-0136): the host's
 *  own projects, beside the local ones and never mixed into them. */
export function HostProjects({ term }: { term: string }) {
	const tabs = useServerStore((s) => s.tabs);
	const book = useQuery({ queryKey: queryKeys.servers(), queryFn: () => cmd.listServers() });
	const ids = new Set(tabs.filter((t) => t.via === 'core').map((t) => t.serverId));
	const hosts = (book.data?.servers ?? []).filter((s) => ids.has(s.id));
	return hosts.map((s) => <HostSection key={s.id} server={s} term={term} />);
}
