import { ModeEmpty } from '@components/layout/ModeEmpty';
import { WorkspaceLogoSlot } from '@components/brand/Brand';
import { ProjectIcon } from '@components/layout/ProjectIcon';
import { Button } from '@locus/ui';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useQuery } from '@tanstack/react-query';
import { useGitModeStore } from '@store/gitModeStore';
import { AgentPopover } from './AgentPopover';
import { ConflictBanner } from './ConflictBanner';
import { GitActionBar } from './GitActionBar';
import { GitHistory } from './GitHistory';
import { LocalChanges } from './LocalChanges';

/** The full-window view of the selected Git tab (specs/05-features.md F35). */
export function GitModeView() {
	const tabs = useGitModeStore((s) => s.tabs);
	const activeDir = useGitModeStore((s) => s.activeDir);
	const tab = tabs.find((t) => t.dir === activeDir);

	return (
		<div data-testid="git-mode-view" className="flex min-h-0 min-w-0 flex-1 flex-col">
			{tab ? (
				// Keyed on the directory so selection and paging belong to one checkout.
				<GitTabBody key={tab.dir} projectId={tab.projectId} dir={tab.dir} />
			) : (
				<div className="flex min-h-0 min-w-0 flex-1 pr-2 pb-2">
					<div className="flex min-w-0 flex-1 flex-col rounded-xl border border-border bg-background shadow-card">
						<OpenAProject />
					</div>
				</div>
			)}
		</div>
	);
}

function GitTabBody({ projectId, dir }: { projectId: string; dir: string }) {
	const section = useGitModeStore((s) => s.sectionByDir[dir]) ?? 'history';
	return (
		// The sidebar on the chrome, everything about the checkout in one card on
		// it, as the session column is (ADR-0090).
		<div className="flex min-h-0 min-w-0 flex-1 pr-2 pb-2">
			<div className="flex min-w-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-background shadow-card">
				<GitActionBar dir={dir} />
				<AgentPopover dir={dir} projectId={projectId} />
				<ConflictBanner dir={dir} projectId={projectId} />
				<main className="flex min-h-0 min-w-0 flex-1 flex-col">
					{section === 'history' ? (
						<GitHistory dir={dir} projectId={projectId} />
					) : (
						<LocalChanges dir={dir} />
					)}
				</main>
			</div>
		</div>
	);
}

/** With no Git tab open: the projects, one click each from their history, and
 *  Open repository for anything else (F35, ADR-0100). */
function OpenAProject() {
	const openTab = useGitModeStore((s) => s.openTab);
	const projectsQ = useQuery({ queryKey: queryKeys.projects(), queryFn: () => cmd.listProjects() });
	const projects = projectsQ.data ?? [];
	if (projects.length === 0)
		return <ModeEmpty>Open a repository to view its history and changes.</ModeEmpty>;
	return (
		<div
			data-testid="git-pick-project"
			className="workspace-picker mx-auto h-full min-h-0 w-full max-w-md overflow-y-auto p-8 text-center"
		>
			<WorkspaceLogoSlot />
			<h2 className="mt-3 mb-1 font-semibold text-base">Open a project&apos;s repository</h2>
			<p className="mb-4 text-muted-foreground text-sm">
				Choose a project below or use Open repository to browse folders.
			</p>
			<ul className="flex flex-col gap-1">
				{projects.map((p) => (
					<li key={p.id}>
						<Button
							variant="outline"
							className="w-full justify-start gap-2"
							onClick={() => openTab(p.id, p.realPath)}
						>
							<ProjectIcon name={p.displayName} size={18} />
							<span className="truncate">{p.displayName}</span>
						</Button>
					</li>
				))}
			</ul>
		</div>
	);
}
