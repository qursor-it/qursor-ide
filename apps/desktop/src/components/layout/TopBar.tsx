import { useLocation } from '@tanstack/react-router';
import { ChatLauncher } from './ChatLauncher';
import { useChatLaunch } from '@store/chatLaunch';
import { Plus } from 'lucide-react';
import { AppRail } from './AppRail';
import { DevBadge } from './DevBadge';
import { Brand } from '@components/brand/Brand';
import { ServerTabs } from '@components/servers/ServerModeView';
import { CanvasTabs } from '@components/layout/CanvasTabs';
import { GitOpenMenu, GitTabs } from '@components/layout/GitTabs';
import { SessionTabs } from '@components/layout/SessionTabs';
import { SidebarCollapseButton } from '@components/layout/ModeSidebar';
import { Button, IconButton } from '@locus/ui';
import { useChordLabel, useChordTitle } from '@hooks/useShortcuts';
import { usePaletteStore } from '@store/paletteStore';
import { useGitModeStore } from '@store/gitModeStore';
import { usePanelStore } from '@store/panelStore';
import { PanelRight, Search } from 'lucide-react';

export function TopBar({
	actions,
	panelAvailable,
}: {
	panelAvailable: boolean;
	actions: React.Ref<HTMLDivElement>;
}) {
	const open = usePanelStore((s) => s.open);
	const toggle = usePanelStore((s) => s.toggle);
	const overview = useLocation({ select: (l) => /^\/projects\/[^/]+\/?$/.test(l.pathname) });
	const mode = useGitModeStore((s) => s.mode);
	// The chord rides on the tooltip these buttons already had (F28).
	const panelTitle = useChordTitle('Toggle file tree', 'toggleFilePanel');
	const paletteChord = useChordLabel('openPalette');
	const openPalette = usePaletteStore((s) => s.setOpen);

	return (
		<div className="shrink-0 bg-chrome">
			<header className="flex h-13 items-center gap-3 px-3">
				<span className="flex items-center gap-1.5 border-r border-border pr-3">
					<Brand />
					<DevBadge />
				</span>
				<AppRail>
					{/* ADR-0162: reserve the mode actions' width across modes so search stays put. */}
					<div className="flex min-w-0 flex-1 justify-center px-2">
						<Button
							variant="secondary"
							size="sm"
							data-testid="open-palette"
							onClick={() => openPalette(true)}
							className="w-full max-w-md justify-start gap-2 bg-secondary/70 font-normal text-muted-foreground hover:bg-secondary"
						>
							<Search />
							<span className="truncate">Search sessions, projects and actions…</span>
							{paletteChord && (
								<kbd className="ml-auto rounded border border-border bg-background px-1.5 font-sans text-xs">
									{paletteChord}
								</kbd>
							)}
						</Button>
					</div>
					<div
						ref={actions}
						data-testid="mode-action"
						className="flex w-40 shrink-0 items-center [&>button]:w-full [&>button]:justify-start [&>button]:pl-4"
					>
						{mode === 'sessions' && !overview && (
							<Button onClick={() => useChatLaunch.getState().show()}>
								<Plus />
								New chat
							</Button>
						)}
						{mode === 'git' && <GitOpenMenu />}
					</div>
				</AppRail>
				<ChatLauncher />
			</header>
			{/* Row 2, the work row (ADR-0100): the open sessions in Sessions mode, the
			    open repositories in Git mode, each its own list. Both stay mounted and
			    the idle one is hidden, so a mode flip costs the session strip nothing. */}
			<div className="flex h-10 items-center gap-2 px-2 pb-1">
				<div className="flex w-28 shrink-0 items-center [&>button]:w-full [&>button]:justify-start">
					<SidebarCollapseButton />
				</div>
				<div className={mode !== 'sessions' ? 'hidden' : 'flex min-w-0 flex-1 items-center'}>
					<SessionTabs />
				</div>
				{mode === 'git' && <GitTabs />}
				{mode === 'canvas' && <CanvasTabs />}
				{mode === 'servers' && <ServerTabs />}
				{mode === 'sessions' && panelAvailable && (
					<IconButton
						size="md"
						className="mr-1 size-9"
						aria-label="Toggle file tree"
						aria-pressed={open}
						title={panelTitle}
						onClick={toggle}
					>
						<PanelRight />
					</IconButton>
				)}
			</div>
		</div>
	);
}
