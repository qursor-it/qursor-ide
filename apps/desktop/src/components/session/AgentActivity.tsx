import './agentActivity.css';
import type {
	AgentId,
	Delegation,
	RunningSubagent,
	SessionSummary,
	TerminalStatus,
} from '@locus/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
	DialogTrigger,
	IconButton,
	cn,
} from '@locus/ui';
import { skipToken, useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ChevronRight, Orbit } from 'lucide-react';
import { useId, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { AgentMark } from '@components/layout/AgentMark';
import { DROP_KEYFRAMES, DROP_STILL } from '@components/brand/locusMark';
import { agentName } from '@lib/agents';
import { useMotion } from '@lib/motion';
import { queryKeys } from '@lib/queryKeys';
import { useTerminalStore } from '@store/terminalStore';
import { describeDelegation, footerDelegates } from './Delegations';

interface Props {
	projectId: string;
	sessionId: string;
	active: Delegation[];
	sessions: SessionSummary[];
}
interface Entry {
	id: string;
	title: string;
	detail: string;
	agent: AgentId | null;
	label: string;
	status: TerminalStatus;
	locked?: boolean;
}

const limit = 8;
function cellPosition(index: number, count: number) {
	if (index === 0) return { x: 50, y: 50 };
	const angle = ((index - 1) * Math.PI * 2) / count - Math.PI / 5;
	return { x: 50 + 35 * Math.cos(angle), y: 50 + 35 * Math.sin(angle) };
}

function Cell({ entry, main }: { entry: Entry; main: boolean }) {
	const gradient = useId();
	const motion = useMotion();
	const moving = motion === 'full' && entry.status === 'working';
	return (
		<svg viewBox="0 0 64 64" aria-hidden="true" className="activity-drop">
			<defs>
				<linearGradient id={gradient} x2="1" y2="1">
					<stop stopColor="#7193C8" />
					<stop offset="1" stopColor="#694F9C" />
				</linearGradient>
			</defs>
			<path
				d={DROP_STILL}
				fill={
					entry.status === 'waiting_input'
						? '#9B86D9'
						: entry.status === 'stopped'
							? 'var(--muted-foreground)'
							: `url(#${gradient})`
				}
			>
				{moving && (
					<animate
						attributeName="d"
						values={DROP_KEYFRAMES.join(';')}
						dur={main ? '7s' : '5.5s'}
						repeatCount="indefinite"
						calcMode="spline"
						keyTimes="0;.33;.66;1"
						keySplines=".45 0 .55 1;.45 0 .55 1;.45 0 .55 1"
					/>
				)}
			</path>
			{entry.status === 'waiting_input' ? (
				<path d="M27 24v16m10-16v16" stroke="white" strokeWidth="5" strokeLinecap="round" />
			) : (
				<circle cx="32" cy="32" r="8" fill="white" />
			)}
		</svg>
	);
}

function ActivityDialog({
	entries,
	projectId,
	close,
}: {
	entries: Entry[];
	projectId: string;
	close: () => void;
}) {
	const navigate = useNavigate();
	const [hot, highlight] = useState<string | null>(null);
	const [page, setPage] = useState(0);
	const pages = Math.ceil((entries.length - 1) / limit);
	const current = Math.min(page, pages - 1);
	const start = 1 + current * limit;
	const shown = [entries[0], ...entries.slice(start, start + limit)];
	function open(entry: Entry) {
		if (entry.locked) return;
		close();
		void navigate({
			to: '/projects/$projectId/sessions/$sessionId',
			params: { projectId, sessionId: entry.id },
		});
	}
	const bind = (entry: Entry) => ({
		'aria-disabled': entry.locked,
		'data-highlighted': hot === entry.id,
		onPointerEnter: () => highlight(entry.id),
		onPointerLeave: () => highlight(null),
		onFocus: () => highlight(entry.id),
		onBlur: () => highlight(null),
		onClick: () => open(entry),
	});
	return (
		<>
			<DialogHeader>
				<DialogTitle>Agent activity</DialogTitle>
				<DialogDescription>
					Choose a cell or a row to open the session. The main chat is in the center.
				</DialogDescription>
			</DialogHeader>
			<div className="agent-grid">
				<div className="agent-map">
					<svg viewBox="0 0 100 100" aria-hidden="true" className="absolute inset-0 size-full">
						{shown.slice(1).map((entry, i) => {
							const { x, y } = cellPosition(i + 1, shown.length - 1);
							return (
								<g key={entry.id}>
									<line
										x1="50"
										y1="50"
										x2={x}
										y2={y}
										stroke="currentColor"
										opacity={hot === entry.id ? 1 : 0.32}
										strokeWidth=".55"
									/>
									{entry.status === 'working' && (
										<line
											className="activity-signal"
											x1="50"
											y1="50"
											x2={x}
											y2={y}
											stroke="currentColor"
											pathLength="100"
											strokeLinecap="round"
											strokeWidth="1.25"
											strokeDasharray="1 110"
											style={{ animationDelay: `${-i * 0.74}s` }}
										/>
									)}
								</g>
							);
						})}
					</svg>
					{shown.map((entry, i) => {
						const { x, y } = cellPosition(i, shown.length - 1);
						return (
							<IconButton
								key={entry.id}
								{...bind(entry)}
								aria-label={`Open ${entry.title} · ${entry.label}`}
								title={`${entry.title} · ${entry.label}`}
								className="agent-cell"
								data-root={i === 0}
								data-status={entry.status}
								style={{ left: `${x}%`, top: `${y}%` }}
							>
								<Cell entry={entry} main={i === 0} />
							</IconButton>
						);
					})}
				</div>
				<div className="flex min-w-0 flex-col gap-1">
					{shown.map((entry) => (
						<Button
							key={entry.id}
							{...bind(entry)}
							variant="ghost"
							className="agent-row h-auto w-full justify-start gap-3 px-3 py-2 text-left"
							title={`${entry.title} · ${entry.detail}`}
						>
							{entry.agent ? <AgentMark agent={entry.agent} /> : <Orbit />}
							<span className="min-w-0 flex-1">
								<span className="flex items-center gap-2">
									<span className="truncate font-semibold">{entry.title}</span>
									<span
										className={cn(
											'ml-auto text-xs',
											entry.status === 'waiting_input' ? 'text-primary' : 'text-muted-foreground',
										)}
									>
										{entry.label}
									</span>
								</span>
								<span className="block truncate text-muted-foreground text-xs">
									{entry.agent && agentName(entry.agent)}
									{entry.agent && ' · '}
									{entry.detail}
								</span>
							</span>
							{!entry.locked && <ChevronRight />}
						</Button>
					))}
				</div>
			</div>
			{pages > 1 && (
				<div className="flex items-center justify-end gap-3 text-xs">
					<Button
						size="sm"
						variant="outline"
						disabled={!current}
						onClick={() => setPage(current - 1)}
					>
						Previous
					</Button>
					{current + 1} / {pages}
					<Button
						size="sm"
						variant="outline"
						disabled={current === pages - 1}
						onClick={() => setPage(current + 1)}
					>
						Next
					</Button>
				</div>
			)}
		</>
	);
}

export function AgentActivity({ projectId, sessionId, active, sessions }: Props) {
	const [visible, setVisible] = useState(false);
	const delegates = footerDelegates(active, sessionId);
	const parent = delegates[0]?.parentSessionId ?? sessionId;
	const ids = [parent, ...delegates.map((d) => d.sessionId)];
	const states = useTerminalStore(useShallow((s) => ids.map((id) => s.bySession[id]?.status)));
	const agent = useTerminalStore((s) => s.bySession[parent]?.agent);
	// F23: ShellFooter owns the single polling interval.
	const { data } = useQuery<RunningSubagent[]>({
		queryKey: queryKeys.runningSubagents(sessionId),
		queryFn: skipToken,
	});
	const native = parent === sessionId && states[0] && states[0] !== 'stopped' ? (data ?? []) : [];
	if (!native.length && !delegates.length) return null;
	const summary = sessions.find((s) => s.id === parent);
	const status = states[0] ?? 'unknown';
	const entries: Entry[] = [
		{
			id: parent,
			title: 'Main chat',
			detail: summary?.title || 'Parent session',
			agent: agent ?? summary?.agent ?? null,
			status,
			label: {
				working: 'Working',
				unknown: 'Unknown',
				stopped: 'Stopped',
				waiting_input: 'Needs you',
			}[status],
		},
	];
	for (const [i, d] of delegates.entries()) {
		const live = states[i + 1];
		const state = describeDelegation(d.status, live);
		const locked = d.status === 'pendingApproval';
		const title = sessions.find((s) => s.id === d.sessionId)?.title;
		entries.push({
			id: d.sessionId,
			title: title || d.prompt,
			detail: locked
				? 'Answer in the approval dialog'
				: title && title !== d.prompt
					? d.prompt
					: 'Delegated session',
			agent: d.agent,
			label: live === 'stopped' && !locked ? 'Stopped' : state.label,
			status: state.dot,
			locked,
		});
	}
	for (const a of native) {
		const id = `agent-${a.id}`;
		const indexed = sessions.some((s) => s.id === id && s.subagentOf === parent);
		entries.push({
			id,
			title: a.description || a.agentType,
			agent: 'claude',
			detail: a.agentType + (indexed ? ' · Read only' : ' · Waiting for transcript'),
			status: 'working',
			label: 'Working',
			locked: !indexed,
		});
	}
	return (
		<Dialog open={visible} onOpenChange={setVisible}>
			<DialogTrigger asChild>
				<Button
					size="sm"
					variant="quiet"
					className="shrink-0 gap-1 text-xs"
					aria-label="Agent activity"
					title="Agent activity"
				>
					<Orbit />
					{entries.length - 1}
				</Button>
			</DialogTrigger>
			<DialogContent className="max-h-[90vh] max-w-[min(94vw,850px)] overflow-auto">
				<ActivityDialog entries={entries} projectId={projectId} close={() => setVisible(false)} />
			</DialogContent>
		</Dialog>
	);
}
