import { useConversations } from '@store/conversations';
import { Button } from '@locus/ui';

import { type AppMode, useGitModeStore } from '@store/gitModeStore';
import { useAttentionStore } from '@store/attentionStore';
import { useServerStore } from '@store/serverStore';
import { useSidebarStore } from '@store/sidebarStore';
import { useTerminalStore } from '@store/terminalStore';

import { AgentMascot } from '@components/brand/AgentMascot';
import { Server } from 'lucide-react';
import { type ReactNode } from 'react';

export function ModeSwitch() {
	const mode = useGitModeStore((s) => (s.mode === 'servers' ? 'servers' : 'sessions'));
	const collapsed = useSidebarStore((s) => s.collapsed);
	const toggleCollapsed = useSidebarStore((s) => s.toggleCollapsed);
	const setMode = useGitModeStore((s) => s.setMode);
	// Sessions that need you, waiting or unseen: the Sessions icon's badge.
	const unseen = useAttentionStore((s) => s.unseen);
	const chatCount = useConversations(
		(s) => Object.values(s.chats).filter((c) => c.waiting || unseen[c.id]).length,
	);
	const needsYou = useTerminalStore(
		(s) =>
			Object.entries(s.bySession).filter(([id, t]) => t.status === 'waiting_input' || unseen[id])
				.length,
	);
	// Agent commands on servers waiting for a yes or no (ADR-0110).
	const confirmsWaiting = useServerStore((s) => s.confirms.length);

	const pick = (next: AppMode) => {
		// Clicking the icon of the mode you are in is the way back to a collapsed
		// sidebar; switching to another mode leaves it as it is (ADR-0115).
		if (next === mode && collapsed) toggleCollapsed();
		setMode(next);
	};

	const half = (value: AppMode, label: string, count: number, icon: ReactNode) => (
		<Button
			variant="ghost"
			type="button"
			role="tab"
			aria-selected={mode === value}
			aria-label={label}
			title={label}
			data-testid={`mode-${value}`}
			className={`relative gap-2 h-8 px-2 text-sm items-center justify-center rounded-lg [&_svg]:size-4.5 ${
				mode === value
					? 'bg-primary/10 text-primary'
					: 'text-muted-foreground hover:bg-secondary/60 hover:text-foreground'
			}`}
			onClick={() => pick(value)}
		>
			{icon}
			<span className="hidden min-[1130px]:inline">{label}</span>
			{count > 0 && (
				<span
					data-testid={`mode-${value}-count`}
					className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground tabular-nums"
				>
					{count}
				</span>
			)}
		</Button>
	);

	return (
		<div
			role="tablist"
			aria-label="Mode"
			aria-orientation="horizontal"
			className="flex items-center gap-1"
		>
			{half('sessions', 'Sessions', needsYou + chatCount, <AgentMascot />)}
			{half('servers', 'Servers', confirmsWaiting, <Server />)}
		</div>
	);
}
