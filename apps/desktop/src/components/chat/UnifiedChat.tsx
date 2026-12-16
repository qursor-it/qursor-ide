import { AgentMark } from '@components/layout/AgentMark';
import { BrandIcon } from '@components/brand/Brand';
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
	Wrench,
	X,
} from 'lucide-react';
import { memo, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

export interface UnifiedChatProps {
	projectName: string;
	claudeProfileId?: string | null;
	choices: ChatChoice[];
	selection: ChatSelection;
	onSelect: (selection: ChatSelection) => void;
	messages: ChatMessage[];
	busy: boolean;
	error: string | null;
	onSend: (text: string, shareHistory: boolean, attachments: ChatAttachment[]) => Promise<boolean>;
	checking?: boolean;
	stopping?: boolean;
	onRetry?: () => void;
	onStop: () => void;
	onClose: () => void;
	onClear: () => void;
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
			<div className="ml-auto w-fit max-w-[88%] whitespace-pre-wrap rounded-2xl rounded-br-sm bg-secondary px-4 py-2.5 text-secondary-foreground leading-relaxed [overflow-wrap:anywhere]">
				<span className="sr-only">You </span>
				<Attachments files={item.attachments} />
				{item.text}
			</div>
		);
	}
	if (item.role === 'tool') {
		return (
			<details className="group rounded-xl border border-border px-3 py-2">
				<summary className="flex items-center gap-2 text-muted-foreground text-xs">
					<Wrench className="size-3.5" />
					{name} tool activity
					<ChevronRight className="ml-auto size-3.5 group-open:rotate-90" />
				</summary>
				<pre className="mt-2 max-h-56 overflow-auto whitespace-pre-wrap font-mono text-xs [overflow-wrap:anywhere]">
					{item.text}
				</pre>
			</details>
		);
	}
	return (
		<article className="min-w-0">
			<div className="mb-2 flex items-center gap-2 font-medium">
				<Mark provider={item.provider} />
				{name}
				{item.model && item.model !== name && (
					<span className="truncate font-normal text-muted-foreground text-xs">{item.model}</span>
				)}
			</div>
			<div className="prose prose-sm prose-tokens max-w-none overflow-x-auto [overflow-wrap:anywhere] prose-headings:text-sm prose-code:text-xs">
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
				className="h-8 w-auto min-w-0 max-w-full gap-1.5 rounded-full border-transparent bg-transparent px-2 text-xs hover:bg-secondary sm:max-w-44"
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
	projectName,
	claudeProfileId,
	choices,
	selection,
	onSelect,
	messages,
	busy: running,
	checking = false,
	stopping = false,
	onRetry,
	error,
	onSend,
	onStop,
	onClose,
	onClear,
}: UnifiedChatProps) {
	const [draft, setDraft] = useState('');
	const busy = running || stopping;
	const attachments = useAttachments(busy);
	const context = messages
		.slice()
		.reverse()
		.find((m) => m.provider === selection.provider && m.usage)?.usage;
	const tooLong = exceedsMessageLimit(draft);
	const [confirmClear, setConfirmClear] = useState(false);
	const [following, setFollowing] = useState(true);
	const viewport = useRef<HTMLDivElement>(null);
	const composer = useRef<HTMLTextAreaElement>(null);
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
	const handoff = otherAgents.length > 0 && agent && !unavailable && !checking;
	useLayoutEffect(() => {
		const el = viewport.current;
		if (el && following) el.scrollTop = el.scrollHeight;
	}, [messages, following, busy]);

	async function send(share: boolean) {
		if (!canSend) return;
		setFollowing(true);
		composer.current?.focus();
		if (await onSend(draft, share, attachments.files)) {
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
				<DialogTitle className="shrink-0 font-medium text-sm tracking-normal">
					Unified chat
				</DialogTitle>
				<DialogDescription className="flex min-w-0 items-center gap-1.5 text-xs">
					<Folder className="size-3.5 shrink-0" />
					<span className="truncate">{projectName}</span>
				</DialogDescription>
				<div className="ml-auto flex items-center gap-2">
					<PlanMeters
						provider={provider}
						profileId={provider === 'claude' ? claudeProfileId : null}
					/>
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
					<IconButton
						size="md"
						aria-label="Close chat"
						title={busy ? 'Stop and close chat' : 'Close chat'}
						onClick={onClose}
					>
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
						<h2 className="font-semibold">What would you like to explore?</h2>
						<p className="text-muted-foreground leading-relaxed">
							Ask about this project or plan a change. Each agent keeps its own context until you
							choose to share it.
						</p>
					</div>
				) : (
					<div
						role="log"
						aria-label="Conversation"
						aria-busy={busy}
						className="mx-auto max-w-3xl space-y-5 py-5"
					>
						{messages.map((item) => (
							<Message key={item.id} item={item} name={nameOf(item.provider)} />
						))}
						{busy && (
							<div role="status" className="flex items-center gap-2 text-muted-foreground text-xs">
								<LoaderCircle className="size-3.5 motion-safe:animate-spin" />
								{stopping ? 'Stopping…' : `${nameOf(provider)} is working`}
							</div>
						)}
					</div>
				)}
			</div>
			<div className="mx-auto w-full max-w-[50rem] shrink-0 px-4 pb-4 pt-2">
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
				{checking && (
					<div role="status" className="mb-2 flex items-center gap-2 text-muted-foreground text-xs">
						<LoaderCircle className="size-3.5 motion-safe:animate-spin" />
						Checking {nameOf(provider)} CLI…
					</div>
				)}
				{!checking && (error || unavailable) && (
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
					<div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-muted/50 px-3 py-2 text-xs">
						<span className="min-w-40 flex-1">
							<strong>Send</strong> uses only {agent.name} history. Choose{' '}
							<strong>Share and send</strong> to include recent messages from{' '}
							{otherAgents.map(nameOf).join(', ')}.
						</span>
						<Button
							size="sm"
							variant="outline"
							className="text-xs"
							disabled={!canSend}
							onClick={() => void send(true)}
						>
							<Share2 />
							Share and send
						</Button>
					</div>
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
				<div className="relative rounded-3xl border border-border bg-popover p-3 shadow-sm focus-within:border-muted-foreground/50">
					{attachments.dragging && (
						<div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-3xl border-2 border-dashed border-primary bg-card/95 font-medium">
							Drop images or text files to attach
						</div>
					)}
					{!busy && (
						<Attachments
							files={attachments.files}
							remove={attachments.reading ? undefined : attachments.remove}
						/>
					)}

					<Textarea
						ref={composer}
						onPaste={(event) => {
							const files = Array.from(event.clipboardData.files);
							if (!busy && files.length) {
								event.preventDefault();
								void attachments.add(files);
							}
						}}
						value={busy ? '' : draft}
						readOnly={busy}
						aria-invalid={tooLong}
						aria-label="Message"
						placeholder={agent ? `Message ${agent.name}…` : 'Write a message…'}
						rows={2}
						className="min-h-16 max-h-40 resize-none border-0 bg-transparent px-2 py-1.5 text-sm leading-relaxed focus-visible:ring-0 focus-visible:ring-offset-0 [field-sizing:content]"
						onChange={(event) => setDraft(event.target.value)}
						onKeyDown={(event) => {
							if (
								event.key === 'Enter' &&
								!event.shiftKey &&
								!event.altKey &&
								!event.nativeEvent.isComposing
							) {
								event.preventDefault();
								void send(false);
							}
						}}
					/>
					<div className="mt-2 flex items-end gap-2">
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
								<Picker
									label="Model"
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
						</div>
						<ContextMeter usage={context} />
						{busy ? (
							<Button
								variant="secondary"
								aria-label="Stop"
								title="Stop"
								className="size-8 rounded-full p-0"
								onClick={onStop}
								disabled={stopping}
							>
								<Square />
							</Button>
						) : (
							<Button
								aria-label="Send"
								title="Send"
								className="size-8 rounded-full p-0"
								disabled={!canSend}
								onClick={() => void send(false)}
							>
								<ArrowUp />
							</Button>
						)}
					</div>
				</div>
				<p className="mt-2 text-center text-muted-foreground text-xs">
					{provider === 'codex'
						? 'Read-only sandbox.'
						: provider === 'claude'
							? 'Claude Code tools disabled.'
							: 'ACP uses the agent’s local permissions.'}{' '}
					Check your CLI billing settings. Recent messages are stored on this device. Attachments
					are temporary.
				</p>
			</div>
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
