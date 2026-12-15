import { wheelScrollsX } from '@lib/wheel';
import { TAB_LOOK } from '@components/layout/SessionTabs';
import { TabGroup } from '@components/layout/TabGroup';
import { ProjectIcon } from '@components/layout/ProjectIcon';
import { DndContext } from '@dnd-kit/core';
import { SortableContext, horizontalListSortingStrategy } from '@dnd-kit/sortable';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
	Button,
	Input,
} from '@locus/ui';
import { queryKeys } from '@lib/queryKeys';
import { groupSortId } from '@lib/tabGroups';
import { cmd, pickFolder } from '@lib/tauri';
import { type GitTab, isLooseRepo, looseRepoId, useGitModeStore } from '@store/gitModeStore';
import { useQuery } from '@tanstack/react-query';
import { GitBranch, Plus, X } from 'lucide-react';
import { useState } from 'react';

/**
 * The Git tab strip, row 2 of the top bar in Git mode (specs/05-features.md
 * F35): the session strip's shape, grouped under the same project chips. No
 * reordering — tabs stay in the order they were opened.
 */
export function GitTabs() {
	const tabs = useGitModeStore((s) => s.tabs);
	const activeDir = useGitModeStore((s) => s.activeDir);

	const projectsQ = useQuery({ queryKey: queryKeys.projects(), queryFn: () => cmd.listProjects() });
	const projects = projectsQ.data ?? [];
	const nameOf = (id: string) =>
		isLooseRepo(id)
			? (id.split(/[\\/]/).filter(Boolean).pop() ?? id)
			: (projects.find((p) => p.id === id)?.displayName ?? id);
	// Groups in first-seen order, tabs keeping theirs.
	const groups = [...new Set(tabs.map((t) => t.projectId))].map((projectId) => ({
		projectId,
		tabs: tabs.filter((t) => t.projectId === projectId),
	}));
	const [folded, setFolded] = useState<Set<string>>(new Set());
	const toggle = (id: string) =>
		setFolded((c) => {
			const next = new Set(c);
			if (!next.delete(id)) next.add(id);
			return next;
		});

	return (
		<div
			role="tablist"
			aria-label="Git tabs"
			data-testid="git-tabs"
			className="scrollbar-hairline flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto py-0.5"
			onWheel={wheelScrollsX}
		>
			{/* `TabGroup` is sortable, so it needs the contexts even with nothing to
			    move. */}
			<DndContext>
				<SortableContext
					items={groups.map((g) => groupSortId(g.projectId))}
					strategy={horizontalListSortingStrategy}
				>
					{groups.map((g) => {
						// The active tab stays drawn when its group is folded, as in the
						// session strip.
						const collapsed = folded.has(g.projectId) && !g.tabs.some((t) => t.dir === activeDir);
						return (
							<TabGroup
								key={g.projectId}
								projectId={g.projectId}
								name={nameOf(g.projectId)}
								collapsed={collapsed}
								count={g.tabs.length}
								onToggle={toggle}
								onNudge={() => {}}
							>
								{!collapsed &&
									g.tabs.map((tab) => (
										<GitTabItem key={tab.dir} tab={tab} active={tab.dir === activeDir} />
									))}
							</TabGroup>
						);
					})}
				</SortableContext>
			</DndContext>
		</div>
	);
}

export function GitOpenMenu() {
	const openTab = useGitModeStore((s) => s.openTab);
	const { data: projects = [] } = useQuery({
		queryKey: queryKeys.projects(),
		queryFn: () => cmd.listProjects(),
	});
	const [filter, setFilter] = useState('');
	const [menuOpen, setMenuOpen] = useState(false);
	const needle = filter.trim().toLowerCase();
	const shown = projects.filter(
		(p) =>
			!needle ||
			p.displayName.toLowerCase().includes(needle) ||
			p.realPath.toLowerCase().includes(needle),
	);
	return (
		<DropdownMenu
			open={menuOpen}
			onOpenChange={(open) => {
				setMenuOpen(open);
				if (!open) setFilter('');
			}}
		>
			<DropdownMenuTrigger asChild>
				{/* Labelled, not a bare +: this is how another project's history is
					    opened, and a glyph alone did not say so (ADR-0100). */}
				<Button
					variant="default"
					size="default"
					aria-label="Open Git tab"
					title="Open another project's repository"
					data-testid="git-open-tab"
					className="w-full"
				>
					<Plus /> Open repository
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align="end">
				<DropdownMenuItem
					data-testid="git-open-repository"
					onSelect={() =>
						void pickFolder('Open repository').then((dir) => {
							if (dir) openTab(looseRepoId(dir), dir);
						})
					}
				>
					Open repository…
				</DropdownMenuItem>
				{projects.length > 0 && (
					<>
						<DropdownMenuSeparator />
						<div className="px-1 py-1">
							<Input
								autoFocus
								value={filter}
								onChange={(e) => setFilter(e.target.value)}
								// The menu's typeahead would steal every letter; only the keys
								// that move into the list or close it reach it.
								onKeyDown={(e) => {
									if (e.key !== 'ArrowDown' && e.key !== 'Escape') e.stopPropagation();
									if (e.key === 'Enter' && shown[0]) {
										openTab(shown[0].id, shown[0].realPath);
										setMenuOpen(false);
										setFilter('');
									}
								}}
								placeholder="Filter projects…"
								aria-label="Filter projects"
								data-testid="git-open-filter"
								className="h-7 text-sm"
							/>
						</div>
						{shown.length === 0 && (
							<p className="px-2 py-1.5 text-muted-foreground text-xs">No project matches.</p>
						)}
					</>
				)}
				{shown.map((p) => (
					<DropdownMenuItem key={p.id} onSelect={() => openTab(p.id, p.realPath)}>
						<ProjectIcon name={p.displayName} size={16} />
						{p.displayName}
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function GitTabItem({ tab, active }: { tab: GitTab; active: boolean }) {
	const activate = useGitModeStore((s) => s.activate);
	const closeTab = useGitModeStore((s) => s.closeTab);
	const refsQ = useQuery({
		queryKey: queryKeys.gitRefs(tab.dir),
		queryFn: () => cmd.gitRefs(tab.dir),
	});
	const refs = refsQ.data;
	const current = refs?.local.find((b) => b.current);
	const label =
		refs?.head ?? (refs?.headSha ? 'detached' : (tab.dir.split(/[\\/]/).pop() ?? tab.dir));

	return (
		<div
			role="tab"
			aria-selected={active}
			tabIndex={0}
			data-testid="git-tab"
			data-dir={tab.dir}
			title={tab.dir}
			className={`group flex h-8 max-w-60 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-2.5 text-sm ${TAB_LOOK(active)}`}
			onClick={() => activate(tab.dir)}
			onKeyDown={(e) => {
				if (e.key === 'Enter' || e.key === ' ') {
					e.preventDefault();
					activate(tab.dir);
				}
			}}
		>
			<GitBranch className="size-3.5 shrink-0" aria-hidden />
			<span className="min-w-0 flex-1 truncate">{label}</span>
			{current && (current.ahead > 0 || current.behind > 0) && (
				<span className="shrink-0 text-xs tabular-nums opacity-80">
					{current.ahead > 0 && `↑${current.ahead}`}
					{current.behind > 0 && ` ↓${current.behind}`}
				</span>
			)}
			<button
				type="button"
				aria-label={`Close Git tab ${label}`}
				className={`-mr-1 rounded-md p-0.5 text-muted-foreground/70 hover:bg-secondary hover:text-foreground focus-visible:opacity-100 ${
					active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
				}`}
				onClick={(e) => {
					e.stopPropagation();
					closeTab(tab.dir);
				}}
			>
				<X className="size-3" />
			</button>
		</div>
	);
}
