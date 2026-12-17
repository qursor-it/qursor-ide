import { AgentTools, localTool, type ToolSettings } from './AgentTools';
import { latestUsage } from './nativeMemory';
import { ModelPicker } from './ModelPicker';
import { FileMention } from './FileMention';
import { TurnActivity, type Activity } from './TurnActivity';
import { TurnFailure } from './TurnFailure';
import { formatError } from '@lib/errors';
import { AgentMark } from '@components/layout/AgentMark';
import { BrandIcon } from '@components/brand/Brand';
import { ChatApprovals } from './ChatApprovals';
import type { ChatApproval, ChatMode } from '@locus/types';
import { ChatMarkdown } from './ChatMarkdown';
import { Attachments, AddAttachment, useAttachments } from './ChatAttachments';
import { PlanMeters, ContextMeter } from './ChatMeters';
import type {
	ChatAttachment,
	ChatChoice,
	ChatMessage,
	ChatProvider,
	ChatSelection,
} from '@locus/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogTitle,
	IconButton,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	Textarea,
} from '@locus/ui';
import {
	ArrowDown,
	ArrowUp,
	ChevronRight,
	CircleAlert,
	Folder,
	LoaderCircle,
	Orbit,
	Share2,
	Square,
	Trash2,
	Undo2,
	Wrench,
	X,
} from 'lucide-react';
import { memo, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface UnifiedChatProps {
	cwd?: string;
	tools?: ToolSettings;
	projectName: string;
	active?: boolean;
	draft?: string;
	onDraft?: (text: string) => void;
	mode?: ChatMode;
	onMode?: (mode: ChatMode) => void;
	approval?: ChatApproval | null;
	onResolved?: (id: string) => void;
	delegate?: boolean;
	temporary?: boolean;
	onInsert?: () => void;
	checkout?: ReactNode;
	suggestedContext?: string;

	claudeProfileId?: string | null;
	choices: ChatChoice[];
	selection: ChatSelection;
	onSelect: (selection: ChatSelection) => void;
	messages: ChatMessage[];
	memoryScope: string;
	busy: boolean;
	error: string | null;
	onSend: (
		text: string,
		shareHistory: boolean,
		attachments: ChatAttachment[],
		compact?: boolean,
	) => Promise<boolean>;
	canCompact?: boolean;
	includeHistory: boolean;
	onHistoryChange: (include: boolean) => void;
	checking?: boolean;
	stopping?: boolean;
	onRetry?: () => void;
	onStop: () => void;
	onClose: () => void;
	onClear: () => void;
	activity?: Activity | null;
	inspector?: (include: boolean, attached: boolean) => ReactNode;
	exchangeActions?: (item: ChatMessage) => ReactNode;
	queuePanel?: ReactNode;
	onQueue?: (text: string, share: boolean) => void;
	onSteer?: (text: string) => Promise<void>;
	onRollback?: () => void;
}

export function exceedsMessageLimit(draft: string): boolean {
	return draft.length > 64000 || new TextEncoder().encode(draft).byteLength > 64000;
}

function Mark({ provider }: { provider: ChatProvider }) {
	return provider === 'antigravity' ? (
		<Orbit aria-hidden className="size-3.5 shrink-0" />
	) : (
		<AgentMark agent={provider} aria-hidden />
	);
}

const Message = memo(function Message({ item, name }: { item: ChatMessage; name: string }) {
	if (item.role === 'user') {
		return (
			<div className="-mx-2 flex gap-2 bg-secondary/60 px-2 py-1.5">
				<ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={2.5} />
				<div className="min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]">
					<span className="sr-only">You </span>
					<Attachments files={item.attachments} />
					{item.text}
				</div>
			</div>
		);
	}
	if (item.role === 'tool') {
		return (
			<details className="group text-xs">
				<summary className="flex cursor-pointer items-center gap-2 text-muted-foreground hover:text-foreground">
					<Wrench aria-hidden className="size-4 shrink-0" />
					{name} tool activity
					<ChevronRight aria-hidden className="size-3.5 shrink-0 group-open:rotate-90" />
				</summary>
				<pre className="ml-2 mt-1 max-h-56 overflow-auto whitespace-pre-wrap border-l border-border pl-4 font-mono [overflow-wrap:anywhere]">
					{item.text}
				</pre>
			</details>
		);
	}
	return (
		<article className="min-w-0 pl-6">
			<div className="-ml-6 mb-1 flex items-center gap-2 font-semibold text-xs">
				<span className="flex size-4 shrink-0 items-center justify-center">
					<Mark provider={item.provider} />
				</span>
				{name}
				{item.model && item.model !== name && (
					<span className="truncate font-normal text-muted-foreground text-xs">{item.model}</span>
				)}
			</div>
			<div className="prose prose-sm prose-tokens max-w-none overflow-x-auto font-mono leading-5 [overflow-wrap:anywhere] prose-headings:text-sm prose-p:my-2 prose-ul:my-2 prose-ol:my-2 prose-code:text-xs">
				<ChatMarkdown text={item.text} />
			</div>
			<Attachments files={item.attachments} large />
		</article>
	);
});

function Picker({
	label,
	value,
	options,
	disabled,
	onChange,
	icon,
}: {
	label: string;
	value: string;
	options: { id: string; name: string; unavailable?: string | null }[];
	disabled: boolean;
	onChange: (id: string) => void;
	icon?: ReactNode;
}) {
	// Radix reserves the empty string for clearing the selection. Indexes keep
	// the default item selectable without reserving any provider model id.
	const index = options.findIndex((item) => item.id === value);
	return (
		<Select
			value={index < 0 ? '' : String(index)}
			disabled={disabled}
			onValueChange={(key) => {
				const item = options[Number(key)];
				if (item && !item.unavailable) onChange(item.id);
			}}
		>
			<SelectTrigger
				aria-label={label}
				className="h-8 w-auto min-w-0 max-w-full gap-1.5 rounded-md border-transparent bg-transparent px-2 text-xs hover:bg-secondary sm:max-w-44"
			>
				{icon}
				<SelectValue placeholder={label}>
					<span>{options[index]?.name ?? label}</span>
				</SelectValue>
			</SelectTrigger>
			<SelectContent>
				{options.map((item, i) => (
					<SelectItem key={item.id} value={String(i)} disabled={!!item.unavailable}>
						{item.name}
						{item.unavailable && (
							<span className="ml-2 whitespace-normal text-muted-foreground text-xs">
								{item.unavailable}
							</span>
						)}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

export function UnifiedChat({
	tools,
	cwd,
	projectName,
	active = true,
	draft: savedDraft,
	onDraft,
	mode = 'auto',
	onMode,
	approval,
	onResolved,
	delegate = false,
	temporary = false,
	onInsert,
	checkout,
	suggestedContext,
	claudeProfileId,
	choices,
	selection,
	onSelect,
	messages,
	memoryScope,
	busy: running,
	checking = false,
	stopping = false,
	onRetry,
	error,
	onSend,
	canCompact,
	includeHistory,
	onHistoryChange,
	onStop,
	onClose,
	onClear,
	onRollback,
	inspector,
	exchangeActions,
	queuePanel,
	onQueue,
	onSteer,
	activity,
}: UnifiedChatProps) {
	const [localDraft, setLocalDraft] = useState('');
	const draft = savedDraft ?? localDraft;
	const setDraft = onDraft ?? setLocalDraft;
	const busy = running || stopping;
	const attachments = useAttachments(busy || !active);
	const context = latestUsage(messages, memoryScope);
	const [historyIndex, recall] = useState(-1);
	const [panel, setPanel] = useState<ReturnType<typeof localTool>>();
	const [follow, setFollow] = useState('');
	const [steering, setSteering] = useState(false);
	const [steerError, setSteerError] = useState('');
	const tooLong = exceedsMessageLimit(busy ? follow : draft);
	const [rollback, setRollback] = useState(false);
	const lastQuestion = messages.at(-2);
	const canRollback =
		!!onRollback &&
		!busy &&
		!draft &&
		!attachments.reading &&
		!attachments.files.length &&
		lastQuestion?.role === 'user' &&
		messages.at(-1)?.role === 'assistant';
	const [compactScope, setCompactScope] = useState<string>();
	const [confirmClear, setConfirmClear] = useState(false);
	const [following, setFollowing] = useState(true);
	const viewport = useRef<HTMLDivElement>(null);
	const composer = useRef<HTMLTextAreaElement>(null);
	useLayoutEffect(() => {
		if (active) composer.current?.focus({ preventScroll: true });
	}, [active]);
	useEffect(() => {
		if (!active || !busy) return;
		function interrupt(event: KeyboardEvent) {
			if (
				event.defaultPrevented ||
				event.isComposing ||
				event.repeat ||
				event.shiftKey ||
				event.altKey ||
				event.metaKey
			)
				return;
			if (
				document.querySelector(
					'[role="dialog"],[role="alertdialog"],[role="listbox"],[role="menu"]',
				)
			)
				return;
			const target = event.target;
			if (
				target instanceof HTMLElement &&
				!attachments.target.current?.contains(target) &&
				target.closest('input,textarea,[contenteditable=true],.xterm,.monaco-editor')
			)
				return;
			if (event.ctrlKey && event.key.toLowerCase() === 'c') {
				if (
					window.getSelection()?.toString() ||
					(target instanceof HTMLTextAreaElement && target.selectionStart !== target.selectionEnd)
				)
					return;
			} else if (event.key !== 'Escape' || event.ctrlKey) return;
			event.preventDefault();
			event.stopPropagation();
			onStop();
		}
		window.addEventListener('keydown', interrupt, true);
		return () => window.removeEventListener('keydown', interrupt, true);
	}, [active, busy, onStop, attachments.target]);
	const { provider, model, effort } = selection;
	const agent = choices.find((c) => c.id === provider);
	const go = provider === 'opencode';
	const models =
		agent?.models.filter((m) => m.id && (!go || m.id.startsWith('opencode-go/'))) ?? [];
	const modelId = provider === 'claude' && !model ? 'default' : model;
	const selected = models.find((m) => m.id === modelId);
	const unavailable =
		agent?.unavailable ??
		(!agent
			? 'Choose an available agent to send a message.'
			: go && !models.length
				? 'No OpenCode Go models available.'
				: null);
	const canSend =
		!busy &&
		!checking &&
		!tooLong &&
		!unavailable &&
		!attachments.reading &&
		(draft.trim().length > 0 || attachments.files.length > 0) &&
		((!go && !model) || !!selected) &&
		(!effort || selected?.efforts.includes(effort));
	const otherAgents = Array.from(
		new Set(
			messages.filter((m) => m.provider !== provider && m.role !== 'tool').map((m) => m.provider),
		),
	);
	const nameOf = (id: ChatProvider) => choices.find((c) => c.id === id)?.name ?? id;
	const nativeCompact =
		canCompact && !attachments.files.length && (includeHistory || !otherAgents.length);
	const handoff = otherAgents.length > 0 && agent && !unavailable && !checking;
	useLayoutEffect(() => {
		const el = viewport.current;
		if (active && el && following) el.scrollTop = el.scrollHeight;
	}, [messages, following, busy, active, approval]);

	if (!active) return null;
	function openTools(command: '/skills' | '/mcp') {
		setDraft(
			draft
				.trimStart()
				.replace(/^\/\w*/, '')
				.trimStart(),
		);
		setPanel(command);
	}
	const modeCommand = /^\s*\/(plan|auto)(?:\s+|$)/i;
	const localFollow =
		!!localTool(follow) || modeCommand.test(follow) || follow.trim() === '/compact';
	async function send() {
		if (busy) {
			if (localFollow) {
				setSteerError('Wait for this turn to finish before using this command.');
				return;
			}
			if (onQueue && follow.trim() && !tooLong && !steering) {
				onQueue(follow, includeHistory);
				setFollow('');
				setSteerError('');
			}
			return;
		}
		const command = localTool(draft);
		if (command) return openTools(command);
		const change = modeCommand.exec(draft);
		if (change) {
			onMode?.(change[1].toLowerCase() === 'plan' ? 'plan' : 'auto');
			setDraft(draft.slice(change[0].length));
			return;
		}
		if (
			draft === '/undo' &&
			lastQuestion?.role === 'user' &&
			!attachments.files.length &&
			onRollback
		) {
			setDraft('');
			setRollback(true);
			return;
		}
		if (draft === '/model') {
			const picker = attachments.target.current?.querySelector<HTMLElement>('[aria-label="Model"]');
			if (picker) {
				setDraft('');
				picker.click();
			}
			return;
		}
		if (draft.trim() === '/compact' && nativeCompact) {
			if (canSend) setCompactScope(memoryScope);
			return;
		}
		if (draft === '/review' || draft.trim() === '/compact') {
			onMode?.('plan');
			setDraft(
				draft === '/review'
					? 'Review the current changes for regressions and missing tests.'
					: 'Summarize this conversation for a fresh thread. Include decisions, changes, outstanding tasks and open questions.',
			);
			return;
		}
		if (!canSend) return;
		recall(-1);
		setFollowing(true);
		composer.current?.focus();
		if (await onSend(draft, includeHistory && otherAgents.length > 0, attachments.files)) {
			setDraft('');
			attachments.reset();
		}
	}

	return (
		<div
			ref={attachments.target}
			data-testid="unified-chat"
			className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit] bg-card text-foreground text-sm"
		>
			<header className="flex h-12 shrink-0 items-center gap-3 border-b border-border px-4">
				<h1 className="shrink-0 font-medium text-sm tracking-normal">
					{delegate ? 'Subagent' : 'Unified chat'}
				</h1>
				<div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
					<Folder className="size-3.5 shrink-0" />
					<span className="truncate">{projectName}</span>
				</div>
				{checkout}
				<div className="ml-auto flex items-center gap-2">
					{inspector?.(includeHistory, attachments.files.length > 0)}
					{canRollback && (
						<IconButton
							title="Edit last message"
							aria-label="Edit last message"
							size="md"
							onClick={() => setRollback(true)}
						>
							<Undo2 />
						</IconButton>
					)}
					{messages.length > 0 && (
						<IconButton
							size="md"
							title="Clear conversation"
							aria-label="Clear conversation"
							disabled={busy}
							onClick={() => setConfirmClear(true)}
						>
							<Trash2 />
						</IconButton>
					)}
					<IconButton size="md" aria-label="Close chat" title="Hide chat" onClick={onClose}>
						<X />
					</IconButton>
				</div>
			</header>
			<div
				ref={viewport}
				className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
				onScroll={(event) => {
					const view = event.currentTarget;
					setFollowing(view.scrollHeight - view.scrollTop - view.clientHeight < 48);
				}}
			>
				{messages.length === 0 && !busy ? (
					<div className="mx-auto flex min-h-full max-w-sm flex-col items-center justify-center gap-3 py-6 text-center">
						<BrandIcon className="size-12" />
						<h2 className="font-semibold">
							{delegate ? 'Assign a task' : 'What would you like to explore?'}
						</h2>
						<p className="text-muted-foreground leading-relaxed">
							{delegate
								? 'Choose an agent and write a brief. It works in this project with its own conversation. You decide which results to send back.'
								: 'Describe a task or switch to Plan to explore it first. Use @codex or @claude to assign tasks, or /team to plan them.'}
						</p>
						{delegate && suggestedContext && (
							<>
								<Button
									size="sm"
									variant="outline"
									disabled={draft.includes('<main-context>')}
									onClick={() => {
										setDraft(draft.trim() ? `${draft}\n\n${suggestedContext}` : suggestedContext);
										composer.current?.focus();
									}}
								>
									<Share2 />
									Include main context
								</Button>
								<p className="text-xs text-muted-foreground">
									Review up to six recent messages in your draft before sending. Files and tool
									output stay out.
								</p>
							</>
						)}
					</div>
				) : (
					<div
						role="log"
						aria-label="Conversation"
						aria-busy={busy}
						className="w-full space-y-3 py-4 font-mono leading-5"
					>
						{messages.map((item) => (
							<div key={item.id}>
								<Message item={item} name={nameOf(item.provider)} />
								{item.role === 'assistant' && exchangeActions?.(item)}
							</div>
						))}
						{busy && activity && (
							<TurnActivity activity={activity} provider={nameOf(provider)} waiting={!!approval} />
						)}
						{busy && !activity && (
							<div role="status" className="flex items-center gap-2 text-muted-foreground text-xs">
								<LoaderCircle className="size-3.5 motion-safe:animate-spin" />
								{stopping ? 'Stopping…' : `${nameOf(provider)} is working · Esc to stop`}
							</div>
						)}
					</div>
				)}
			</div>
			<div className="w-full shrink-0 px-4 pb-2 pt-1">
				{!following && messages.length > 0 && (
					<Button
						size="sm"
						variant="secondary"
						className="mx-auto mb-2 flex text-xs"
						onClick={() => setFollowing(true)}
					>
						<ArrowDown />
						Latest message
					</Button>
				)}
				{approval && onResolved && <ChatApprovals approval={approval} onResolved={onResolved} />}
				{onInsert && !busy && (
					<div className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-xl bg-muted/50 px-3 py-2 text-muted-foreground text-xs">
						<span>Review the latest text reply in your main draft before sending.</span>
						<Button variant="outline" size="sm" onClick={onInsert}>
							Insert result in main
						</Button>
					</div>
				)}
				{checking && (
					<div role="status" className="mb-2 flex items-center gap-2 text-muted-foreground text-xs">
						<LoaderCircle className="size-3.5 motion-safe:animate-spin" />
						Checking {nameOf(provider)} CLI…
					</div>
				)}
				{queuePanel}
				{!busy && follow && (
					<div className="flex items-center gap-2 text-xs">
						<span className="flex-1 truncate font-mono">{follow}</span>
						<Button
							variant="ghost"
							size="sm"
							onClick={() => {
								setDraft([draft, follow].filter(Boolean).join('\n'));
								setFollow('');
								setSteerError('');
							}}
						>
							Add to draft
						</Button>
						<Button
							size="sm"
							variant="ghost"
							onClick={() => {
								setFollow('');
								setSteerError('');
							}}
						>
							Discard
						</Button>
					</div>
				)}
				{steerError && (
					<p role="alert" className="text-xs text-destructive">
						{steerError}
					</p>
				)}
				{!busy && !checking && error && !unavailable && (
					<TurnFailure
						error={error}
						disabled={!canSend}
						onRetry={() => void send()}
						onSwitch={() =>
							composer.current
								?.closest('[data-testid="unified-chat"]')
								?.querySelector<HTMLElement>('[aria-label="Agent"]')
								?.focus()
						}
					/>
				)}
				{!checking && unavailable && (
					<div
						role="alert"
						className="mb-2 flex max-h-24 items-start gap-2 overflow-auto text-destructive text-xs [overflow-wrap:anywhere]"
					>
						<CircleAlert className="size-4 shrink-0" />
						<span className="min-w-0 flex-1">{error || unavailable}</span>
						{unavailable && onRetry && (
							<Button
								variant="outline"
								size="sm"
								className="text-foreground text-xs"
								onClick={onRetry}
							>
								Retry
							</Button>
						)}
					</div>
				)}
				{!checking && !unavailable && go && !selected && (
					<p role="status" className="mb-2 text-muted-foreground text-xs">
						Choose an OpenCode Go model to send a message.
					</p>
				)}
				{tooLong && (
					<p role="alert" className="mb-2 text-destructive text-xs">
						Shorten the message to 64,000 UTF-8 bytes or less.
					</p>
				)}
				{handoff && !busy && (
					<Button
						variant="ghost"
						size="sm"
						className="mb-1 h-auto max-w-full justify-start gap-1.5 whitespace-normal px-1 py-1 text-left text-muted-foreground text-xs"
						aria-pressed={includeHistory}
						aria-label="Include other providers’ recent text"
						onClick={() => onHistoryChange(!includeHistory)}
						title="Excluding other providers disconnects native sessions for this thread. Files and tool output stay out."
					>
						<Share2 className={includeHistory ? 'text-primary' : 'opacity-50'} />
						{includeHistory
							? `Sending recent text from ${otherAgents.map(nameOf).join(', ')} to ${agent.name}`
							: `Only ${agent.name} history`}
						<span className="text-primary">{includeHistory ? 'Exclude' : 'Include all'}</span>
					</Button>
				)}
				{attachments.error && (
					<p role="alert" className="mb-2 text-destructive text-xs">
						{attachments.error}
					</p>
				)}
				{attachments.reading && (
					<p role="status" className="mb-2 text-muted-foreground text-xs">
						Reading files…
					</p>
				)}
				<div className="relative border-t border-border bg-secondary/30 px-2 py-1.5 focus-within:border-primary/60">
					{attachments.dragging && (
						<div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-md border-2 border-dashed border-primary bg-card/95 font-medium">
							Drop images or text files to attach
						</div>
					)}
					{!busy && (
						<Attachments
							files={attachments.files}
							remove={attachments.reading ? undefined : attachments.remove}
						/>
					)}

					<div className="flex items-start gap-1">
						<span aria-hidden="true" className="pt-1.5 pl-1 font-mono font-semibold text-primary">
							❯
						</span>
						<Textarea
							ref={composer}
							onPaste={(event) => {
								const files = Array.from(event.clipboardData.files);
								if (!busy && files.length) {
									event.preventDefault();
									void attachments.add(files);
								}
							}}
							value={busy ? follow : draft}
							readOnly={stopping || steering || (busy && !onQueue)}
							aria-invalid={tooLong}
							aria-label="Message"
							placeholder={
								busy ? 'Queue a follow-up…' : agent ? `Message ${agent.name}…` : 'Write a message…'
							}
							rows={1}
							className="min-h-10 max-h-40 resize-none border-0 bg-transparent px-1 py-1.5 font-mono text-sm leading-relaxed shadow-none focus-visible:ring-0 focus-visible:ring-offset-0 [field-sizing:content]"
							onChange={(event) => {
								recall(-1);
								(busy ? setFollow : setDraft)(event.target.value);
							}}
							onKeyDown={(event) => {
								if (
									!busy &&
									!event.shiftKey &&
									!event.ctrlKey &&
									!event.altKey &&
									!event.nativeEvent.isComposing &&
									(event.key === 'ArrowUp' || event.key === 'ArrowDown') &&
									(!draft || historyIndex >= 0)
								) {
									const prompts = messages.filter((m) => m.role === 'user').reverse();
									if (prompts.length) {
										event.preventDefault();
										const n = Math.min(
											prompts.length - 1,
											Math.max(-1, historyIndex + (event.key === 'ArrowUp' ? 1 : -1)),
										);
										recall(n);
										setDraft(prompts[n]?.text ?? '');
										return;
									}
								}
								if (
									event.key === 'Enter' &&
									!event.shiftKey &&
									!event.altKey &&
									!event.nativeEvent.isComposing
								) {
									event.preventDefault();
									void send();
								}
							}}
						/>
					</div>
					{cwd && !busy && (
						<FileMention
							cwd={cwd}
							draft={draft}
							onDraft={setDraft}
							focus={() => composer.current?.focus()}
						/>
					)}
					{!busy && draft.startsWith('/') && !draft.includes(' ') && (
						<div className="flex flex-wrap gap-1">
							{[
								'/plan',
								'/auto',
								'/model',
								'/review',
								'/mcp',
								'/skills',
								'/compact',
								'/undo',
								...(!delegate ? ['/team'] : []),
							]
								.filter((c) => c.startsWith(draft))
								.map((c) => (
									<Button
										key={c}
										size="sm"
										variant="ghost"
										onClick={() => {
											if (c === '/skills' || c === '/mcp') return openTools(c);
											if (c === '/auto' || c === '/plan') {
												onMode?.(c === '/plan' ? 'plan' : 'auto');
												setDraft('');
												composer.current?.focus();
												return;
											}
											setDraft(c === '/team' ? '/team ' : c);
											composer.current?.focus();
										}}
									>
										{c}
									</Button>
								))}
						</div>
					)}
					<div className="mt-1 flex items-end gap-2 border-t border-border/50 pt-1">
						<AddAttachment
							disabled={busy || attachments.reading || attachments.files.length >= 4}
							add={attachments.add}
						/>
						<div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-1">
							<Picker
								label="Agent"
								icon={agent && <Mark provider={provider} />}
								value={provider}
								disabled={busy || !choices.length}
								options={choices}
								onChange={(id) => {
									const next = choices.find((c) => c.id === id);
									if (next) onSelect({ provider: next.id, model: '', effort: '' });
								}}
							/>
							{!!models.length && (
								<ModelPicker
									provider={provider}
									value={modelId}
									disabled={busy || checking || !!unavailable}
									options={
										go || provider === 'claude'
											? models
											: [{ id: '', name: 'Default model' }, ...models]
									}
									onChange={(id) => onSelect({ provider, model: id, effort: '' })}
								/>
							)}
							{!!selected?.efforts.length && (
								<Picker
									label="Reasoning"
									value={effort}
									disabled={busy || checking || !!unavailable}
									options={[
										{ id: '', name: 'Default reasoning' },
										...selected.efforts.filter(Boolean).map((id) => ({ id, name: id })),
									]}
									onChange={(id) => onSelect({ ...selection, effort: id })}
								/>
							)}
							{mode === 'plan' && (
								<span
									className="text-xs text-muted-foreground"
									data-testid="chat-plan"
									title="Use /auto to exit Plan"
								>
									Plan
								</span>
							)}
						</div>
						{tools && tools.enabledServers.length > 0 && (
							<Button variant="ghost" size="sm" disabled={busy} onClick={() => setPanel('/mcp')}>
								MCP · {tools.enabledServers.length}
							</Button>
						)}
						{context && <ContextMeter usage={context} />}
						{busy && onQueue && (
							<>
								<Button
									size="sm"
									variant="outline"
									disabled={!follow.trim() || tooLong || steering}
									onClick={() => void send()}
								>
									Queue
								</Button>
								{onSteer && (
									<Button
										size="sm"
										variant="secondary"
										disabled={!follow.trim() || localFollow || tooLong || steering || !!approval}
										onClick={async () => {
											setSteering(true);
											setSteerError('');
											try {
												await onSteer(follow);
												setFollow('');
											} catch (e) {
												setSteerError(formatError(e));
											} finally {
												setSteering(false);
											}
										}}
									>
										Steer
									</Button>
								)}
							</>
						)}
						{busy ? (
							<Button
								variant="secondary"
								aria-label="Stop"
								title="Stop and restore draft (Esc or Ctrl+C)"
								className="size-8 rounded-md p-0"
								onClick={onStop}
								disabled={stopping}
							>
								<Square />
							</Button>
						) : (
							<Button
								aria-label="Send"
								title="Send"
								className="size-8 rounded-md p-0"
								disabled={!canSend && !localTool(draft)}
								onClick={() => void send()}
							>
								<ArrowUp />
							</Button>
						)}
					</div>
				</div>
				<div className="mt-1.5 flex flex-wrap-reverse items-center justify-between gap-x-3 px-1 text-muted-foreground text-xs">
					<p className="min-w-0 flex-1 basis-64">
						Check your CLI billing settings.{' '}
						{temporary
							? 'This conversation is temporary.'
							: 'Recent messages are stored on this device. Attachments are temporary.'}
					</p>
					<PlanMeters
						provider={provider}
						profileId={provider === 'claude' ? claudeProfileId : null}
					/>
				</div>
			</div>
			{panel && tools && !busy && (
				<AgentTools
					{...tools}
					provider={provider}
					mode={mode}
					panel={panel}
					close={() => setPanel(undefined)}
					insert={(text) => {
						const next = [draft, text].filter(Boolean).join('\n\n');
						if (exceedsMessageLimit(next)) return false;
						setDraft(next);
						return true;
					}}
				/>
			)}
			<Dialog
				open={!!compactScope && compactScope === memoryScope}
				onOpenChange={() => setCompactScope(undefined)}
			>
				<DialogContent>
					<DialogTitle>Compact this Codex session?</DialogTitle>
					<DialogDescription>
						Codex will summarize the session and may lose details. This uses your quota. The local
						conversation stays available.
					</DialogDescription>
					<DialogFooter>
						<Button variant="outline" onClick={() => setCompactScope(undefined)}>
							Cancel
						</Button>
						<Button
							disabled={!nativeCompact || !canSend || busy || draft.trim() !== '/compact'}
							onClick={async () => {
								setCompactScope(undefined);
								if (await onSend('/compact', includeHistory && otherAgents.length > 0, [], true))
									setDraft('');
							}}
						>
							Compact session
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog open={rollback} onOpenChange={setRollback}>
				<DialogContent>
					<DialogTitle>Edit last message?</DialogTitle>
					<DialogDescription>
						Move the last prompt back to the composer and remove its reply from this chat. Files
						changed by the agent and provider records will remain unchanged.
					</DialogDescription>
					<DialogFooter>
						<Button variant="outline" onClick={() => setRollback(false)}>
							Cancel
						</Button>
						<Button
							disabled={!canRollback}
							onClick={() => {
								if (!canRollback) return;
								attachments.restore(lastQuestion.attachments ?? []);
								onRollback?.();
								setRollback(false);
								setFollowing(true);
							}}
						>
							Restore draft
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
			<Dialog open={confirmClear} onOpenChange={setConfirmClear}>
				<DialogContent>
					<DialogTitle>Clear this conversation?</DialogTitle>
					<DialogDescription>
						This removes all messages from this chat in Locus. It won’t delete any data held by the
						agents.
					</DialogDescription>
					<DialogFooter>
						<Button variant="outline" onClick={() => setConfirmClear(false)}>
							Cancel
						</Button>
						<Button
							variant="destructive"
							disabled={busy}
							onClick={() => {
								onClear();
								setConfirmClear(false);
								setFollowing(true);
							}}
						>
							Clear chat
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
