import type { Delegation, DelegationList, TerminalStatus } from '@locus/types';
import {
	Button,
	cn,
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@locus/ui';
import { CornerDownRight } from 'lucide-react';
import { AgentMark } from '@components/layout/AgentMark';
import { StatusDot } from '@components/layout/StatusDot';
import { useSessionTitles } from '@hooks/useSessionTitles';
import { agentName } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';

const NONE: DelegationList = { active: [], retired: [] };

/** A project's live delegations and retired delegates (F50), refreshed on
 *  `delegations:changed`. */
export function useDelegations(projectId: string): DelegationList {
	const { data } = useQuery({
		queryKey: queryKeys.delegations(projectId),
		queryFn: () => cmd.listDelegations(projectId),
	});
	return data ?? NONE;
}

/** How many live delegates close with this session (F50, ADR-0126). */
export function liveDelegates(list: DelegationList | undefined, sessionId: string): number {
	return (list?.active ?? []).filter(
		(d) => d.parentSessionId === sessionId && d.status !== 'pendingApproval',
	).length;
}

/** The words and dot for a delegation: its own state, or once it runs, its PTY's. */
export function describeDelegation(
	status: Delegation['status'],
	live: TerminalStatus | undefined,
): { label: string; dot: TerminalStatus; tone: string } {
	if (status === 'pendingApproval')
		return { label: 'Awaiting your approval', dot: 'waiting_input', tone: 'text-primary' };
	if (status === 'starting' || live === undefined)
		return { label: 'Starting', dot: 'unknown', tone: 'text-muted-foreground' };
	if (live === 'waiting_input')
		return { label: 'Needs you', dot: 'waiting_input', tone: 'text-primary' };
	if (live === 'working') return { label: 'Working', dot: 'working', tone: 'text-status-working' };
	return { label: 'Running', dot: live, tone: 'text-muted-foreground' };
}

function useDelegationState(d: Delegation) {
	const live = useTerminalStore((s) => s.bySession[d.sessionId]?.status);
	return describeDelegation(d.status, live);
}

/** What a delegate is doing: the title its agent gave the session, else its brief. */
function useDoing(d: Delegation): string {
	const titles = useSessionTitles([{ projectId: d.projectId }]);
	const title = titles.get(d.sessionId);
	return title && title !== d.prompt ? title : d.prompt;
}

/** The delegates the footer shows for the open session: its own children, or
 *  when it is itself a delegate, its siblings under the same parent (F50). */
export function footerDelegates(active: Delegation[], sessionId: string | undefined): Delegation[] {
	if (!sessionId) return [];
	const own = active.filter((d) => d.parentSessionId === sessionId);
	if (own.length > 0) return own;
	const me = active.find((d) => d.sessionId === sessionId);
	return me ? active.filter((d) => d.parentSessionId === me.parentSessionId) : [];
}

/** At most this many chips before the rest fold into `+N`. */
const MAX_CHIPS = 3;

function useFooterChip(d: Delegation) {
	const state = useDelegationState(d);
	const doing = useDoing(d);
	const pending = d.status === 'pendingApproval';
	const brief = d.prompt !== doing ? ` · Brief: ${d.prompt}` : '';
	const approval = pending ? ' · answer in the approval dialog' : '';
	const title = `${agentName(d.agent)} · ${state.label} · ${doing}${brief}${approval}`;
	return { state, doing, pending, title };
}

function ChipBody({
	d,
	state,
	doing,
}: {
	d: Delegation;
	state: ReturnType<typeof useDelegationState>;
	doing: string;
}) {
	return (
		<>
			<AgentMark agent={d.agent} className="size-3" />
			<span className={cn('max-w-40 truncate', state.tone)}>{doing}</span>
			<StatusDot status={state.dot} className="size-1.5" />
			<span className="sr-only">{state.label}</span>
		</>
	);
}

function FooterDelegateChip({
	d,
	projectId,
	current,
}: {
	d: Delegation;
	projectId: string;
	current: boolean;
}) {
	const { state, doing, pending, title } = useFooterChip(d);
	const cls = cn(
		'flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 font-medium text-xs transition-colors',
		current
			? 'border-border bg-secondary text-foreground'
			: 'border-border/50 text-muted-foreground',
		!pending && 'hover:bg-secondary/50 hover:text-foreground',
	);
	const testId = `footer-delegate-${d.id}`;
	return (
		<li className="flex">
			{pending ? (
				<span data-testid={testId} title={title} className={cls}>
					<ChipBody d={d} state={state} doing={doing} />
				</span>
			) : (
				<Link
					to="/projects/$projectId/sessions/$sessionId"
					params={{ projectId, sessionId: d.sessionId }}
					title={title}
					data-testid={testId}
					aria-current={current ? 'page' : undefined}
					className={cls}
				>
					<ChipBody d={d} state={state} doing={doing} />
				</Link>
			)}
		</li>
	);
}

function FooterDelegateItem({ d, projectId }: { d: Delegation; projectId: string }) {
	const navigate = useNavigate();
	const { state, doing, pending, title } = useFooterChip(d);
	return (
		<DropdownMenuItem
			disabled={pending}
			title={title}
			data-testid={`footer-delegate-${d.id}`}
			className="gap-1.5 text-xs"
			onSelect={() =>
				void navigate({
					to: '/projects/$projectId/sessions/$sessionId',
					params: { projectId, sessionId: d.sessionId },
				})
			}
		>
			<ChipBody d={d} state={state} doing={doing} />
		</DropdownMenuItem>
	);
}

/**
 * The open session's delegates, at the right of the shell footer (F50): one
 * chip per live child with its agent, what it is doing and a status dot. Links,
 * not tabs. Nothing is drawn when there are none to show.
 */
export function FooterDelegates({ projectId }: { projectId: string }) {
	const { sessionId } = useParams({ strict: false }) as { sessionId?: string };
	const shown = footerDelegates(useDelegations(projectId).active, sessionId);
	if (shown.length === 0) return null;
	const rest = shown.slice(MAX_CHIPS);
	return (
		<>
			<span aria-hidden className="h-4 w-px shrink-0 bg-border" />
			<div
				role="group"
				aria-label="Delegated sessions"
				data-testid="footer-delegates"
				className="flex shrink-0 items-center gap-1"
			>
				<ul className="flex items-center gap-1">
					{shown.slice(0, MAX_CHIPS).map((d) => (
						<FooterDelegateChip
							key={d.id}
							d={d}
							projectId={projectId}
							current={d.sessionId === sessionId}
						/>
					))}
				</ul>
				{rest.length > 0 && (
					<DropdownMenu>
						<DropdownMenuTrigger asChild>
							<Button
								variant="quiet"
								size="sm"
								className="shrink-0 font-normal text-xs"
								data-testid="footer-delegates-more"
								aria-label={`${rest.length} more delegated sessions`}
							>
								+{rest.length}
							</Button>
						</DropdownMenuTrigger>
						<DropdownMenuContent align="end">
							{rest.map((d) => (
								<FooterDelegateItem key={d.id} d={d} projectId={projectId} />
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				)}
			</div>
		</>
	);
}

/** Above a delegated session (F50): who handed it the work, and the way back. */
export function DelegationOriginStrip({
	sessionId,
	projectId,
	parentTitle,
}: {
	sessionId: string;
	projectId: string;
	parentTitle: (parentId: string) => string;
}) {
	const navigate = useNavigate();
	const d = useDelegations(projectId).active.find((x) => x.sessionId === sessionId);
	const parentAgent = useTerminalStore((s) =>
		d ? s.bySession[d.parentSessionId]?.agent : undefined,
	);
	if (!d) return null;
	return (
		<div
			data-testid="delegation-origin-strip"
			className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-card px-4 text-xs"
		>
			<span className="flex shrink-0 items-center gap-1 rounded-sm bg-secondary px-1.5 py-0.5 text-secondary-foreground">
				<CornerDownRight className="size-3" />
				delegated by {parentAgent ? agentName(parentAgent) : 'a session'}
			</span>
			<span className="min-w-0 flex-1 truncate text-muted-foreground" title={d.prompt}>
				{d.prompt}
			</span>
			<Button
				variant="outline"
				size="sm"
				className="h-6 max-w-64 shrink-0"
				onClick={() =>
					void navigate({
						to: '/projects/$projectId/sessions/$sessionId',
						params: { projectId, sessionId: d.parentSessionId },
					})
				}
			>
				<span className="truncate">Back to {parentTitle(d.parentSessionId)}</span>
			</Button>
		</div>
	);
}

/** A session's live delegates in the sidebar, nested under its row (F50). */
export function SidebarDelegates({
	delegations,
	parentId,
	projectId,
	pad,
}: {
	delegations: Delegation[];
	parentId: string;
	projectId: string;
	pad: string;
}) {
	return delegations
		.filter((d) => d.parentSessionId === parentId)
		.map((d) => <SidebarDelegate key={d.id} d={d} projectId={projectId} pad={pad} />);
}

function SidebarDelegate({ d, projectId, pad }: { d: Delegation; projectId: string; pad: string }) {
	const state = useDelegationState(d);
	const doing = useDoing(d);
	return (
		<li>
			<Link
				to="/projects/$projectId/sessions/$sessionId"
				params={{ projectId, sessionId: d.sessionId }}
				title={`${agentName(d.agent)} · ${state.label} · ${doing}`}
				data-testid={`sidebar-delegate-${d.id}`}
				className={`flex items-center gap-1.5 py-1 pr-2 ${pad} text-muted-foreground text-xs transition-colors hover:bg-secondary/50 hover:text-foreground [&.active]:text-foreground`}
				activeProps={{ className: 'bg-secondary text-foreground' }}
			>
				<CornerDownRight className="ml-2 size-3 shrink-0 text-muted-foreground/60" />
				<AgentMark agent={d.agent} className="size-3" />
				<span className="min-w-0 flex-1 truncate">{doing}</span>
				<StatusDot status={state.dot} className="size-1.5" />
			</Link>
		</li>
	);
}
