import { ChatAccess, useChatAutonomy } from './ChatApprovals';
import { localTool } from './AgentTools';
import { TeamPlan } from './TeamPlan';
import { parseTeam, readyJobs, type TeamJob } from './teamJobs';
import { ExchangeActions } from './ExchangeActions';
import { useNavigate } from '@tanstack/react-router';
import { ContextInspector } from './ContextInspector';
import {
	archiveLimit,
	contextWindow,
	nativeContext,
	retainedMessages,
	textHistory,
} from './nativeMemory';
import { usePrefsStore } from '@store/prefsStore';
import { Button, IconButton, cn } from '@locus/ui';
import { Square, GitFork, LoaderCircle, CircleAlert, X } from 'lucide-react';
import { useConversations } from '@store/conversations';
import { CheckoutPicker } from './CheckoutPicker';
import { mainContext, insertResult, type ChatDelegate } from './delegates';
import type { ChatMode, ChatApproval } from '@locus/types';
import type {
	ChatMessage,
	Project,
	ChatAttachment,
	ChatChunk,
	ChatTurnResult,
	ChatUsage,
} from '@locus/types';
import { Channel } from '@tauri-apps/api/core';
import { useEffectEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useChatCatalogs, providers, names } from '@hooks/useChatCatalogs';
import { planner, problem } from '@lib/routing';
import { useQuery } from '@tanstack/react-query';
import { queryKeys } from '@lib/queryKeys';
import { cmd, invoke, isTauri } from '@lib/tauri';
import { formatError } from '@lib/errors';
import { turnGuard, TurnInterrupted } from './turnGuard';
import { recordActivity, type Activity } from './TurnActivity';
import { FollowUps, type Queued } from './FollowUps';
import { UnifiedChat } from './UnifiedChat';

type WorkspaceProps = { project: Project; chatId: string; active: boolean };
const main = 'main';
export function ChatWorkspace({ project, chatId, active }: WorkspaceProps) {
	const chat = useConversations((s) => s.chats[chatId]);
	const [tab, open] = useState(main);
	const [runs, setRuns] = useState<Record<string, boolean>>({});
	const [approvals, setApprovals] = useState<Record<string, ChatApproval | null>>({});
	const running = useRef(new Map<string, () => void>());
	const context = useMemo(() => mainContext(chat?.messages ?? []), [chat?.messages]);
	const lastSelection = useRef(chat?.delegates?.at(-1)?.selection);
	const waiting = Object.values(approvals).some(Boolean);
	const limit = usePrefsStore((s) => s.parallelDelegates);
	const [batch, setBatch] = useState<string>();

	useEffect(() => {
		const state = useConversations.getState();
		if (Boolean(state.chats[chatId]?.waiting) !== waiting) state.update(chatId, { waiting });
	}, [chatId, waiting]);
	if (!chat || chat.projectId !== project.id) return null;
	const delegates = chat.delegates ?? [];
	const ready = readyJobs(delegates, limit, project.realPath);
	const latestBatch =
		batch ??
		delegates
			.slice()
			.reverse()
			.find((d) => d.batch)?.batch;
	const team = delegates.filter((d) => latestBatch && d.batch === latestBatch);
	const scheduled = delegates.some((d) => d.scheduled);
	function startTeam(jobs: TeamJob[]) {
		const batchId = crypto.randomUUID();
		const current = useConversations.getState().chats[chatId];
		if (!current) return;
		const additions = jobs.map((job) => ({
			id: crypto.randomUUID(),
			draft: job.text,
			initialMode: job.mode,
			selection: job.selection,
			checkoutPath: job.checkoutPath,
			scheduled: true,
			messages: [],
			batch: batchId,
		}));
		useConversations
			.getState()
			.update(chatId, { draft: '', delegates: [...(current.delegates ?? []), ...additions] });
		setBatch(batchId);
	}
	const selected = delegates.some((d) => d.id === tab) ? tab : main;
	function patch(id: string, change: Partial<ChatDelegate>, stop?: () => void) {
		const { chats, update } = useConversations.getState();
		const latest = chats[chatId];
		if (!latest) return;
		if (id !== main && change.selection) lastSelection.current = change.selection;
		if (change.busy !== undefined) {
			if (change.busy && stop) running.current.set(id, stop);
			else running.current.delete(id);
			setRuns((prev) => ({ ...prev, [id]: !!change.busy }));
		}
		const activity = change.busy === undefined ? {} : { busy: running.current.size > 0 };
		if (id === main) update(chatId, { ...change, ...activity });
		else
			update(chatId, {
				delegates: latest.delegates?.map((d) => (d.id === id ? { ...d, ...change } : d)),
				...activity,
			});
	}
	function delegate() {
		const preferred = usePrefsStore.getState().delegateProvider;
		const id = crypto.randomUUID();
		const { chats, update } = useConversations.getState();
		const current = chats[chatId];
		if (!current) return;
		lastSelection.current ??= current.selection;
		const provider = preferred === 'recent' ? lastSelection.current.provider : preferred;
		const rule = usePrefsStore.getState().routing.defaults[provider];
		update(chatId, {
			delegates: [
				...(current.delegates ?? []),
				{
					id,
					selection: rule?.model
						? { provider, model: rule.model, effort: rule.effort }
						: preferred === 'recent'
							? { ...lastSelection.current }
							: { provider: preferred, model: '', effort: '' },
					checkoutPath: current.checkoutPath,
					messages: [],
				},
			],
		});
		open(id);
	}
	function remove(id: string) {
		const { chats, update } = useConversations.getState();
		if (running.current.has(id) || !chats[chatId]) return;
		update(chatId, { delegates: chats[chatId].delegates?.filter((d) => d.id !== id) });
		if (selected === id) open(main);
	}
	const threads = [
		{
			id: main,
			messages: chat.messages,
			native: chat.native,
			initialMode: chat.initialMode,
			includeHistory: chat.includeHistory,
			recovery: chat.recovery,
			links: chat.links,
			checkoutPath: chat.checkoutPath,
			selection: chat.selection,
			draft: chat.draft,
			error: chat.error,
		},
		...delegates,
	];
	return (
		<section
			data-testid="chat-workspace"
			className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-card"
		>
			<nav
				aria-label="Conversation agents"
				className="flex h-10 shrink-0 items-center gap-1 border-b border-border px-3"
			>
				<div className="flex min-w-0 items-center gap-1 overflow-x-auto">
					{threads.map((thread, index) => {
						const { id } = thread;
						const title =
							index === 0 ? 'Main chat' : `Agent ${index} · ${names[thread.selection.provider]}`;
						return (
							<div
								key={id}
								className={cn('flex items-center rounded-lg', selected === id && 'bg-secondary')}
							>
								<Button
									variant="ghost"
									size="sm"
									className="shrink-0 text-xs"
									aria-pressed={selected === id}
									title={thread.messages[0]?.text.slice(0, 120) || title}
									disabled={delegates.some((d) => d.id === id && d.scheduled)}
									onClick={() => open(id)}
								>
									{approvals[id] ? (
										<CircleAlert className="text-primary" aria-label="Approval needed" />
									) : runs[id] ? (
										<LoaderCircle className="motion-safe:animate-spin" aria-label="Running" />
									) : thread.error ? (
										<CircleAlert aria-label="Error" className="text-destructive" />
									) : null}
									{title}
								</Button>
								{index > 0 && !runs[id] && thread.messages.length === 0 && !thread.draft && (
									<IconButton
										aria-label={`Remove ${title}`}
										className="mr-1"
										onClick={() => remove(id)}
									>
										<X />
									</IconButton>
								)}
							</div>
						);
					})}
				</div>

				<div className="ml-auto flex shrink-0 items-center gap-1">
					{(scheduled || Object.values(runs).filter(Boolean).length > 1) && (
						<Button
							variant="ghost"
							size="sm"
							className="text-xs"
							title="Stop all running tasks in this conversation"
							onClick={() => {
								const state = useConversations.getState();
								state.update(chatId, {
									delegates: state.chats[chatId].delegates?.map((d) =>
										d.scheduled
											? { ...d, scheduled: false, error: 'Cancelled before sending.' }
											: d,
									),
								});
								for (const stop of running.current.values()) stop();
							}}
						>
							<Square />
							Stop all
						</Button>
					)}
					<Button variant="outline" size="sm" className="text-xs" onClick={delegate}>
						<GitFork />
						Delegate
					</Button>
				</div>
			</nav>
			{team.length > 0 && selected === main && (
				<details open className="shrink-0 border-b border-border px-4 py-1 text-xs">
					<summary className="cursor-pointer">
						Team · {team.filter((d) => d.messages.length && !d.busy).length}/{team.length} complete
					</summary>
					<div className="max-h-36 overflow-auto">
						{team.map((d) => (
							<Button
								variant="ghost"
								size="sm"
								className="flex w-full justify-start gap-3 text-xs"
								key={d.id}
								disabled={d.scheduled}
								onClick={() => open(d.id)}
							>
								<strong>{names[d.selection.provider]}</strong>
								<span className="min-w-0 flex-1 truncate text-left font-mono">
									{d.messages[0]?.text ?? d.draft}
								</span>
								<span>
									{approvals[d.id]
										? 'Approval needed'
										: d.scheduled
											? 'Queued'
											: d.busy
												? 'Running'
												: d.error
													? 'Needs attention'
													: d.messages.length
														? 'Done'
														: 'Draft'}
								</span>
							</Button>
						))}
					</div>
					<Button
						variant="outline"
						size="sm"
						disabled={
							!!runs[main] ||
							!team.some((d) => d.messages.length) ||
							team.some((d) => d.busy || d.scheduled)
						}
						onClick={() => {
							const results = team.filter(
								(d) => !d.error && d.messages.at(-1)?.role === 'assistant',
							);
							const summary = results.reduce(
								(text, d) =>
									insertResult(text, names[d.selection.provider], d.messages.at(-1)?.text ?? ''),
								chat.draft ?? '',
							);
							patch(main, { draft: summary });
						}}
					>
						Collect results
					</Button>
				</details>
			)}
			{threads.map((thread) => {
				const reply = thread.messages.at(-1);
				const id = thread.id;
				return (
					<Thread
						key={id}
						project={project}
						active={active && id === selected}
						chatId={chatId}
						thread={thread}
						ready={ready.has(id)}
						onTeam={id === main ? startTeam : undefined}
						patch={(change, stop) => patch(id, change, stop)}
						context={id !== main && id === selected && !thread.messages.length ? context : ''}
						approval={approvals[id] ?? null}
						setApproval={(next) =>
							setApprovals((prev) => ({
								...prev,
								[id]: typeof next === 'function' ? next(prev[id] ?? null) : next,
							}))
						}
						onInsert={
							id !== main && !runs[main] && reply?.role === 'assistant' && reply.text
								? () => {
										if (running.current.has(main)) return;
										const draft = useConversations.getState().chats[chatId]?.draft ?? '';
										patch(main, { draft: insertResult(draft, names[reply.provider], reply.text) });
										open(main);
									}
								: undefined
						}
					/>
				);
			})}
		</section>
	);
}

function Thread({
	ready,
	onTeam,
	project,
	chatId,
	active,
	thread,
	patch,
	context,
	approval,
	setApproval,
	onInsert,
}: WorkspaceProps & {
	thread: ChatDelegate;
	ready: boolean;
	onTeam?: (jobs: TeamJob[]) => void;
	context: string;
	patch: (change: Partial<ChatDelegate>, stop?: () => void) => void;
	approval: ChatApproval | null;
	setApproval: (
		next: ChatApproval | null | ((previous: ChatApproval | null) => ChatApproval | null),
	) => void;
	onInsert?: () => void;
}) {
	const [plan, setPlan] = useState<ReturnType<typeof parseTeam>>([]);
	const navigate = useNavigate();
	const projectId = project.id;
	const folderPath = projectId.startsWith('folder-') ? project.realPath : thread.checkoutPath;
	const { messages, selection, error } = thread;
	const [streamed, show] = useState<ChatMessage[] | null>(null);
	const accessScope = JSON.stringify([
		chatId,
		thread.id,
		project.profileId,
		selection.provider,
		folderPath ?? project.realPath,
	]);
	const access = useChatAutonomy();
	const autonomous = access.data === true && thread.id === main && thread.initialMode !== 'plan';
	const mode: ChatMode =
		thread.initialMode === 'plan'
			? 'plan'
			: autonomous && selection.provider === 'codex'
				? 'full'
				: 'auto';
	const config = useQuery({
		queryKey: queryKeys.agentTools(),
		queryFn: () => cmd.getAgentTools(),
		enabled: autonomous,
	});
	const waitingForAccess =
		thread.id === main &&
		(access.isPending || access.data === null || (autonomous && config.isPending));
	const [tools, setTools] = useState<{
		scope: string;
		names: string[];
		config: typeof config.data;
		status?: Record<string, string>;
	}>();
	const toolScope = JSON.stringify([accessScope, mode, autonomous]);
	if (tools && tools.scope !== toolScope) setTools(undefined);
	else if (tools && tools.config !== config.data)
		setTools({ scope: toolScope, config: config.data, names: [] });
	const automaticServers =
		autonomous && !config.isError
			? (config.data?.servers ?? [])
					.filter(
						(s) =>
							s.providers.some((id) => id === selection.provider) &&
							(config.data?.projects[projectId]?.servers[s.name] ?? s.enabled),
					)
					.map((s) => s.name)
			: [];
	const enabledServers = tools?.scope === toolScope ? tools.names : automaticServers;
	const [busy, setBusy] = useState(false);
	const [queue, setQueue] = useState<Queued[]>([]);
	const [paused, pause] = useState(false);
	const scope = JSON.stringify([
		selection.provider,
		selection.model,
		selection.effort,
		mode,
		autonomous,
		enabledServers,
		folderPath,
	]);
	const scopeFor = (turnMode: ChatMode) =>
		JSON.stringify([
			project.id,
			project.profileId,
			selection.provider,
			selection.model,
			turnMode,
			...(autonomous && turnMode === 'auto' ? ['extended'] : []),
			...(enabledServers.length && turnMode === mode ? [enabledServers] : []),
			folderPath ?? project.realPath,
		]);
	const memoryScope = scopeFor(mode);
	const canCompact =
		selection.provider === 'codex' &&
		!projectId.startsWith('folder-') &&
		!queue.length &&
		!busy &&
		!thread.scheduled &&
		!thread.recovery &&
		!!thread.native &&
		!!thread.links?.some(
			(link) => link.scope === memoryScope && link.cursor === messages.at(-1)?.id,
		);
	const nextQueued = queue[0];
	const canResume = nextQueued?.scope === scope;
	const setError = (error: string | null) => patch({ error });
	const pending = useRef<string | null>(null);
	const [activity, setActivity] = useState<Activity | null>(null);
	const lastRequest = useRef<string | null>(null);
	const guard = useRef<ReturnType<typeof turnGuard> | null>(null);
	const provider = selection.provider;
	const catalogs = useChatCatalogs(projectId, folderPath, active || !!thread.scheduled);
	const routing = usePrefsStore((s) => s.routing);
	const teamCatalogs = providers.map((id, i) => ({
		id,
		name: names[id],
		models: catalogs[i].data?.models ?? [],
		unavailable: catalogs[i].isFetching ? 'Checking CLI…' : (catalogs[i].data?.error ?? null),
	}));
	const query = catalogs[providers.indexOf(provider)];
	const choices = providers.map((id) => ({
		id,
		name: names[id],
		models: id === provider ? (query.data?.models ?? []) : [],
		unavailable:
			id !== provider ? null : query.isFetching ? 'Checking CLI…' : (query.data?.error ?? null),
	}));
	useEffect(
		() => () => {
			guard.current?.stop();
			pending.current = null;
		},
		[],
	);

	const launch = useEffectEvent(() => {
		if (!thread.scheduled || !thread.draft || pending.current) return;
		patch({ scheduled: false });
		void send(thread.draft, false, []);
	});
	useEffect(() => {
		if (!ready || query.isFetching) return;
		const timer = window.setTimeout(() => launch(), 0);
		return () => window.clearTimeout(timer);
	}, [ready, query.isFetching]);
	const dispatchQueued = useEffectEvent((item: Queued) => send(item.text, item.share, [], true));
	useEffect(() => {
		if (
			!nextQueued ||
			busy ||
			paused ||
			pending.current ||
			!canResume ||
			!active ||
			query.isFetching ||
			query.data?.error
		)
			return;
		setQueue((prev) => prev.slice(1));
		void dispatchQueued(nextQueued).then((ok) => {
			if (!ok) {
				pause(true);
				setQueue((prev) => [nextQueued, ...prev]);
			}
		});
	}, [nextQueued, busy, paused, canResume, active, query.isFetching, query.data?.error]);
	async function send(
		text: string,
		shareHistory: boolean,
		attachments: ChatAttachment[],
		queued = false,
		compact = false,
	) {
		if (waitingForAccess) return false;
		if (pending.current || localTool(text) || (!compact && text.trim() === '/compact'))
			return false;
		const tasks = onTeam && !queued ? parseTeam(text) : [];
		if (tasks.length) {
			if (attachments.length) {
				setError('Remove attachments before assigning a team.');
				return false;
			}
			setPlan(tasks);
			return false;
		}
		const planning = !!onTeam && !queued && text.startsWith('/team ');
		const effectiveMode = planning ? 'plan' : mode;
		const planPrefix = planning ? planner(routing, teamCatalogs, '') : '';
		const promptText = planning ? planPrefix + text.slice(6) : text;
		if (thread.id !== main) {
			const issue = problem(selection, usePrefsStore.getState().routing, query.data?.models ?? []);
			if (issue) {
				setError(issue);
				return false;
			}
			const count =
				useConversations.getState().chats[chatId]?.delegates?.filter((d) => d.busy).length ?? 0;
			if (count >= usePrefsStore.getState().parallelDelegates) {
				setError('Subagent limit reached. Wait for another task or change Settings → Agents.');
				return false;
			}
		}
		const requestId = crypto.randomUUID();
		const { provider, model } = selection;
		const message = (role: ChatMessage['role'], body: string): ChatMessage => ({
			id: crypto.randomUUID(),
			role,
			provider,
			model,
			text: body,
		});
		const eligible =
			!planning &&
			!projectId.startsWith('folder-') &&
			!attachments.length &&
			(shareHistory || !messages.some((m) => m.provider !== provider));
		const { native, resume, recent } = nativeContext(thread, messages, memoryScope, eligible);
		if (compact && (!canCompact || !resume || recent.length || text !== '/compact' || queued))
			return false;
		const turnScope = scopeFor(effectiveMode);
		const otherLinks = thread.links?.filter((l) => !native || l.scope !== memoryScope) ?? [];
		if (resume) patch({ links: otherLinks });
		const history = textHistory(recent.filter((m) => shareHistory || m.provider === provider));
		let next: ChatMessage[] = [...messages, { ...message('user', text), attachments }];
		let usage: ChatUsage | undefined;
		const images: ChatAttachment[] = [];

		lastRequest.current = requestId;
		const control = turnGuard(() => {
			void invoke('chat_stop', { requestId }).catch(() => {
				if (lastRequest.current === requestId)
					setError(
						`${names[provider]} could not confirm cancellation. Check running tasks before retrying.`,
					);
			});
		});
		guard.current = control;
		let latest = 'Preparing request';
		setActivity(recordActivity(null, latest));
		function progress(label: string) {
			latest = label;
			setActivity((prev) => recordActivity(prev, label));
		}
		patch({ busy: true, error: null }, () => control.stop());
		pending.current = requestId;
		setBusy(true);
		show(next);
		const onmessage = (chunk: ChatChunk) => {
			if (pending.current !== requestId || control.closed) return;
			if (chunk.kind === 'accepted') {
				// F54: restore the redacted command so a retry still uses the planner in Plan mode.
				const recovery = planning
					? `/team ${
							chunk.text.startsWith(planPrefix) ? chunk.text.slice(planPrefix.length) : chunk.text
						}`
					: chunk.text;
				patch({ recovery });
				return;
			}
			control.activity(chunk.kind === 'approval');
			if (chunk.kind === 'status') {
				const match = /^MCP · (.+?) · (.+)$/.exec(chunk.text);
				if (match && enabledServers.includes(match[1])) {
					const [, name, report] = match;
					setTools((prev) => prev && { ...prev, status: { ...prev.status, [name]: report } });
				}
				progress(chunk.text);
				return;
			}
			progress(
				chunk.kind === 'text'
					? 'Writing response'
					: chunk.kind === 'image'
						? 'Receiving image'
						: chunk.kind === 'approval'
							? 'Waiting for approval'
							: chunk.kind === 'usage'
								? latest
								: chunk.text,
			);
			if (chunk.kind === 'approval') {
				setApproval(chunk.approval);
				return;
			}
			const last = next.at(-1);
			if (chunk.kind === 'tool') next = [...next, message('tool', chunk.text)];
			else {
				if (chunk.kind === 'usage') {
					usage = chunk.usage;
					if (last?.role !== 'assistant') return;
				}
				if (chunk.kind === 'image') images.push(chunk.attachment);
				const updating = last?.role === 'assistant';
				const current = updating ? last : message('assistant', '');
				const part = chunk.kind === 'text' ? chunk.text : '';
				next = [
					...(updating ? next.slice(0, -1) : next),
					{
						...current,
						text: current.text + part,
						usage,
						usageScope: turnScope,
						attachments:
							chunk.kind === 'image'
								? [...(current.attachments ?? []), chunk.attachment]
								: current.attachments,
					},
				];
			}
			show(next);
		};
		if (enabledServers.length && !planning)
			setTools({ scope: toolScope, names: enabledServers, config: config.data });
		const stream = isTauri() ? new Channel<ChatChunk>(onmessage) : { onmessage };
		try {
			const [question, answer, received, finalUsage, sessionId, checkpoint] = await Promise.race([
				control.interrupted,
				invoke<ChatTurnResult>('chat_send', {
					turn: {
						compact,
						contextWindow: contextWindow(messages, turnScope),
						native,
						resume,
						requestId,
						projectId,
						folderPath,
						selection,
						mode: effectiveMode,
						autonomous: autonomous && !planning,
						enabledServers: planning
							? []
							: (config.data?.servers.filter((s) => enabledServers.includes(s.name)) ?? []),
						text: promptText,
						history,
						shareHistory,
						attachments,
					},
					stream,
				}),
			]);
			if (pending.current !== requestId || control.closed) return false;
			const completed = retainedMessages([
				...messages,
				{ ...message('user', question), attachments },
				{
					...message('assistant', answer),
					checkpoint: checkpoint ?? undefined,
					attachments: received?.length ? received : images,
					usage: finalUsage ?? usage,
					usageScope: turnScope,
				},
			]);

			if (planning) {
				const suggested = parseTeam(answer).map((t) =>
					routing.smart ? t : { provider: t.provider, text: t.text },
				);
				if (suggested.length) setPlan(suggested);
			}
			const cursor = completed.at(-1)?.id;
			const links =
				native && sessionId && cursor
					? [...otherLinks.slice(-15), { id: sessionId, scope: memoryScope, cursor }]
					: otherLinks;
			patch({ recovery: undefined, links, messages: completed, ...(queued ? {} : { draft: '' }) });
			return true;
		} catch (e) {
			if (pending.current === requestId) {
				pause(true);
				const detail = e instanceof TurnInterrupted ? e.message : formatError(e);
				setError(
					`${names[provider]} · ${detail} Last activity: ${latest}. ${resume ? 'Native session disconnected. Retry starts fresh with text history. ' : ''}Your draft is ready to edit.`,
				);
			}
			return false;
		} finally {
			control.dispose();
			if (pending.current === requestId) {
				show(null);
				setActivity(null);
				setApproval(null);
				patch({ busy: false, recovery: undefined });
				pending.current = null;
				guard.current = null;
				setBusy(false);
			}
		}
	}

	return (
		<>
			{onTeam && active && plan.length > 0 && (
				<TeamPlan
					project={project}
					checkoutPath={thread.checkoutPath}
					tasks={plan}
					limit={usePrefsStore.getState().parallelDelegates}
					catalogs={teamCatalogs}
					routing={routing}
					onStart={(jobs) => {
						onTeam(jobs);
						setPlan([]);
					}}
					onCancel={() => setPlan([])}
				/>
			)}
			{active && thread.id === main && <ChatAccess />}
			<UnifiedChat
				tools={{
					projectId,
					folderPath,
					enabledServers,
					status: tools?.status,
					changeServers: (names) => setTools({ scope: toolScope, names, config: config.data }),
				}}
				memoryScope={memoryScope}
				cwd={folderPath ?? project.realPath}
				projectName={project.displayName}
				claudeProfileId={project.profileId}
				choices={choices}
				selection={selection}
				active={active}
				temporary={projectId.startsWith('folder-')}
				checkout={<CheckoutPicker chatId={chatId} threadId={thread.id} project={project} />}
				suggestedContext={context}
				delegate={thread.id !== main}
				onInsert={onInsert}
				draft={thread.draft ?? ''}
				onDraft={(draft) => patch({ draft })}
				mode={mode}
				onMode={(next) => {
					patch({ initialMode: next === 'plan' ? 'plan' : 'auto' });
				}}
				includeHistory={thread.includeHistory !== false}
				onHistoryChange={(includeHistory) =>
					patch(includeHistory ? { includeHistory } : { includeHistory, links: [] })
				}
				activity={activity}
				approval={approval}
				onResolved={(approvalId) => {
					if (approval?.approvalId === approvalId && guard.current && !guard.current.closed) {
						guard.current.activity();
						setActivity((prev) => recordActivity(prev, 'Decision sent'));
					}
					setApproval((prev) => (prev?.approvalId === approvalId ? null : prev));
				}}
				onSelect={(s) => {
					const rule =
						thread.id !== main && provider !== s.provider
							? routing.defaults[s.provider]
							: undefined;
					patch({
						selection: rule?.model
							? { provider: s.provider, model: rule.model, effort: rule.effort }
							: s,
						error: null,
					});
				}}
				messages={streamed ?? messages}
				busy={busy}
				error={error ?? null}
				canCompact={canCompact}
				onSend={(text, share, files, compact) => send(text, share, files, false, compact)}
				inspector={(include, attached) => (
					<ContextInspector
						planning={!!onTeam && !!thread.draft?.startsWith('/team ')}
						include={include}
						attached={attached}
						temporary={projectId.startsWith('folder-')}
						memory={thread}
						messages={messages}
						scope={memoryScope}
						provider={provider}
						busy={busy}
						onChange={(v) => patch({ native: v, links: [] })}
					/>
				)}
				exchangeActions={(item) => {
					const index = messages.findIndex((m) => m.id === item.id);
					if (index < 0) return null;
					return (
						<ExchangeActions
							checkpoint={item.checkpoint}
							busy={busy || !!queue.length}
							later={index < messages.length - 1}
							restored={() => patch({ links: [] })}
							rewind={() =>
								patch({ messages: messages.slice(0, index + 1), links: [], error: null })
							}
							fork={() => {
								const state = useConversations.getState();
								const forkId = state.create(projectId, selection);
								state.update(forkId, {
									checkoutPath: thread.checkoutPath,
									messages: textHistory(messages.slice(0, index + 1), archiveLimit),
								});
								void navigate({
									to: '/projects/$projectId/chats/$chatId',
									params: { projectId, chatId: forkId },
								});
							}}
						/>
					);
				}}
				queuePanel={
					<FollowUps
						hold={() => pause(true)}
						items={queue}
						update={setQueue}
						paused={!busy && (paused || !canResume)}
						canResume={canResume}
						resume={() => pause(false)}
					/>
				}
				onQueue={(text, share) => {
					if (!queue.length) pause(false);
					setQueue((prev) => [...prev, { text, share, scope, id: crypto.randomUUID() }]);
				}}
				onSteer={
					provider === 'codex'
						? async (text) => {
								const requestId = pending.current;
								if (!requestId) throw new Error('Turn already finished.');
								await invoke('chat_steer', { requestId, text });
							}
						: undefined
				}

				checking={query.isFetching || waitingForAccess}
				onRetry={query.data?.error ? () => void query.refetch() : undefined}
				onStop={() => guard.current?.stop()}
				onRollback={() => {
					const last = messages.at(-2);
					if (!pending.current && last?.role === 'user' && messages.at(-1)?.role === 'assistant')
						patch({ messages: messages.slice(0, -2), links: [], draft: last.text, error: null });
				}}
				onClose={() => useConversations.getState().close(chatId)}
				onClear={() => {
					setQueue([]);
					patch({ messages: [], links: [], error: null });
				}}
			/>
		</>
	);
}
