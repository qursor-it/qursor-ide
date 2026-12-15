import { createPortal } from 'react-dom';
import { useState } from 'react';
import { useLocation } from '@tanstack/react-router';
import { useCanvasStore } from '@store/canvasStore';
import { CanvasSidebar } from '@components/canvas/CanvasSidebar';
import { GitSidebar } from '@components/gitmode/GitSidebar';
import { PanelEmpty } from '@components/layout/PanelEmpty';
import { PanelResizer } from '@components/layout/PanelResizer';
import { ServerBook } from '@components/servers/ServerModeView';
import { VaultControls } from '@components/settings/VaultControls';
import { Sidebar } from '@components/layout/Sidebar';
import { UpdateBadge } from '@components/layout/UpdateBadge';
import { ZoomControls } from '@components/layout/ZoomControls';
import { Button, Dialog, DialogContent, DialogTitle, DialogDescription } from '@locus/ui';
import { useGitModeStore } from '@store/gitModeStore';
import { useIndexerStore } from '@store/indexerStore';
import { clampSidebarWidth, useSidebarStore } from '@store/sidebarStore';
import { LayoutGrid, PanelLeftClose, PanelLeftOpen } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';

function useNavigationPane() {
	const mode = useGitModeStore((s) => s.mode);
	const board = useCanvasStore((s) => s.selected);
	const key =
		mode === 'sessions' ? 'projectsOpen' : mode === 'canvas' && board ? 'libraryOpen' : null;
	return { key, collapsed: useSidebarStore((s) => (key ? !s[key] : s.collapsed)) };
}
export function ProjectsDialog() {
	// F53: keep pending handoffs and their conflict retries alive between visits.
	const [directory] = useState(() => {
		const el = document.createElement('aside');
		el.className = 'flex min-h-0 flex-1 flex-col';
		return el;
	});
	const sessions = useGitModeStore((s) => s.mode === 'sessions');

	const open = useSidebarStore((s) => s.projectsOpen);
	useEffect(() => {
		if (!sessions && open) useSidebarStore.setState({ projectsOpen: false });
	}, [open, sessions]);
	const path = useLocation({ select: (l) => l.pathname });
	useEffect(
		() => () => {
			useSidebarStore.setState({ projectsOpen: false });
		},
		[path],
	);
	return (
		<>
			{createPortal(
				<>
					<Sidebar />
					<SidebarFooter />
				</>,
				directory,
			)}
			<Dialog
				open={open && sessions}
				onOpenChange={(projectsOpen) => useSidebarStore.setState({ projectsOpen })}
			>
				<DialogContent
					data-testid="projects-dialog"
					className="flex h-[min(76vh,680px)] max-w-2xl flex-col gap-1 overflow-hidden p-3"
					onEscapeKeyDown={(e) => {
						if (e.target instanceof HTMLInputElement && e.target.closest('nav')) e.preventDefault();
					}}
					onOpenAutoFocus={(e) => {
						const input = directory.querySelector('input');
						if (input) {
							e.preventDefault();
							input.focus();
							input.select();
						}
					}}
					onCloseAutoFocus={(e) => {
						if (document.activeElement?.closest('main')) return;
						e.preventDefault();
						document.querySelector<HTMLElement>('[data-testid="sidebar-collapse"]')?.focus();
					}}
				>
					<DialogTitle className="px-3 pt-2">Projects</DialogTitle>
					<DialogDescription className="sr-only">
						Find a project, open a session or manage folders and groups.
					</DialogDescription>
					<div
						className="contents"
						ref={(host) => {
							if (host) host.appendChild(directory);
						}}
					/>
				</DialogContent>
			</Dialog>
		</>
	);
}
export function ModeSidebar() {
	const mode = useGitModeStore((s) => s.mode);
	const width = useSidebarStore((s) => s.width);
	const { collapsed, key } = useNavigationPane();
	const setWidth = useSidebarStore((s) => s.setWidth);
	if (mode === 'sessions') return null;
	if (collapsed && !key && mode !== 'canvas' && mode !== 'servers') return null;

	return (
		<div className={collapsed ? 'hidden' : 'flex shrink-0 pb-2'}>
			<aside
				data-testid={collapsed ? undefined : 'sidebar'}
				style={{ width }}
				className="flex shrink-0 flex-col overflow-hidden rounded-xl border border-border bg-card pt-2"
			>
				{mode === 'canvas' && (
					<div className="flex min-h-0 flex-1 flex-col">
						<CanvasSidebar />
					</div>
				)}
				{mode === 'git' && (
					<div className="flex min-h-0 flex-1 flex-col">
						<GitSlot />
					</div>
				)}
				{mode === 'servers' && (
					<div className="flex min-h-0 flex-1 flex-col">
						<ServerBook />
					</div>
				)}
				<SidebarFooter extra={mode === 'servers' ? <VaultControls /> : undefined} />
			</aside>
			{/* On the sidebar's right edge, so dragging right widens it. Not rendered
			    while collapsed: a handle that resizes nothing lies (ADR-0038). */}
			<PanelResizer
				size={width}
				onSize={setWidth}
				edge="right"
				label="Resize sidebar"
				clamp={clampSidebarWidth}
			/>
		</div>
	);
}

/** The active Git tab's tree; its section is kept per repository in the store. */
function GitSlot() {
	const tab = useGitModeStore((s) => s.tabs.find((t) => t.dir === s.activeDir));
	const section = useGitModeStore((s) => (tab ? s.sectionByDir[tab.dir] : undefined)) ?? 'history';
	const setSection = useGitModeStore((s) => s.setSection);
	if (!tab) return <PanelEmpty>Open a repository from the tab bar.</PanelEmpty>;
	return (
		<GitSidebar
			key={tab.dir}
			dir={tab.dir}
			projectId={tab.projectId}
			section={section}
			onSection={(next) => setSection(tab.dir, next)}
		/>
	);
}

/** The collapse / expand toggle, in the frame's header and, while collapsed, in
 *  the top bar. */
export function SidebarCollapseButton() {
	const { collapsed, key } = useNavigationPane();
	const mode = useGitModeStore((s) => s.mode);
	const toggleCollapsed = useSidebarStore((s) => s.toggleCollapsed);

	// **Focus must not be left on a button that is about to unmount** (F1,
	// ADR-0038). Collapsing removes the frame and expanding removes the top bar's
	// button, and focus on a detached node falls to `<body>`. Whichever instance
	// is left takes it — only when focus was here, so a rescue never pulls it off
	// whatever the rest of the app had it on.
	function onClick(e: React.MouseEvent<HTMLButtonElement>) {
		const here =
			document.activeElement === e.currentTarget ||
			document.activeElement?.closest('[data-testid="sidebar"]') != null;
		if (key) useSidebarStore.setState({ [key]: collapsed });
		else toggleCollapsed();
		if (here) {
			requestAnimationFrame(() =>
				document.querySelector<HTMLElement>('[data-testid="sidebar-collapse"]')?.focus(),
			);
		}
	}

	const label = { sessions: 'Projects', canvas: 'Library', git: 'Refs', servers: 'Servers' }[mode];
	return (
		<Button
			size="sm"
			variant="ghost"
			aria-expanded={!collapsed}
			aria-label={key ? label : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
			aria-haspopup={mode === 'sessions' ? 'dialog' : undefined}
			title={key ? label : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
			data-testid="sidebar-collapse"
			onClick={onClick}
		>
			{mode === 'sessions' ? <LayoutGrid /> : collapsed ? <PanelLeftOpen /> : <PanelLeftClose />}
			{label}
		</Button>
	);
}

/**
 * **A fixed height, not `py-*`.** The updater's badge is 24px tall and everything
 * else in this row is 18px or less, so a footer that hugged its content grew by
 * 6px the moment an update staged itself. `h-9` is the file panel header's
 * height, and it is the badge's 24px plus the padding it wants.
 */
function SidebarFooter({ extra }: { extra?: ReactNode }) {
	const progress = useIndexerStore((s) => s.progress);
	return (
		<footer
			data-testid="sidebar-footer"
			className="flex h-9 shrink-0 items-center gap-2 pr-1.5 pl-3 text-muted-foreground text-xs"
		>
			{/* Indexing is transient and worth saying; in its place, the updater.
			    `@container` so the badge can drop its label when this cell gets narrow. */}
			<span className="@container min-w-0 flex-1 truncate">
				{progress && progress.phase !== 'idle' ? (
					`Indexing… ${progress.processed}/${progress.total}`
				) : (
					<UpdateBadge />
				)}
			</span>
			{extra}
			<ZoomControls />
		</footer>
	);
}
