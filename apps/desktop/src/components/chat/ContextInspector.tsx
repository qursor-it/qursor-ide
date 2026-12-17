import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
	IconButton,
} from '@locus/ui';
import { Database } from 'lucide-react';
import { useState } from 'react';
import { nativeContext, textHistory, type NativeMemory } from './nativeMemory';
import type { ChatMessage, ChatProvider } from '@locus/types';
export function ContextInspector({
	memory,
	messages,
	scope,
	provider,
	busy,
	onChange,
	include,
	attached,
	planning,
	temporary,
}: {
	memory: NativeMemory;
	messages: ChatMessage[];
	scope: string;
	provider: ChatProvider;
	busy: boolean;
	onChange: (v: boolean) => void;
	include: boolean;
	attached: boolean;
	planning: boolean;
	temporary: boolean;
}) {
	const [open, setOpen] = useState(false);
	const excluded = !include && messages.some((m) => m.provider !== provider);
	const { native, resume, recent } = nativeContext(
		memory,
		messages,
		scope,
		!planning && !attached && !excluded && !temporary,
	);
	const items = textHistory(recent.filter((m) => include || m.provider === provider));
	const usage = messages
		.slice()
		.reverse()
		.find((m) => m.role === 'assistant' && m.usageScope === scope)?.usage;
	const readings = [
		['Input', usage?.inputTokens],
		['Cache read', usage?.cacheReadTokens],
		['Cache write', usage?.cacheWriteTokens],
		['Output', usage?.outputTokens],
		['Reasoning', usage?.reasoningTokens],
	] as const;
	return (
		<>
			<IconButton
				size="md"
				title="Context and memory"
				aria-label="Context and memory"
				onClick={() => setOpen(true)}
			>
				<Database className={native ? 'text-primary' : ''} />
			</IconButton>
			<Dialog open={open} onOpenChange={setOpen}>
				<DialogContent className="max-h-[90vh] overflow-y-auto">
					<DialogTitle>Context and memory</DialogTitle>
					<DialogDescription>
						{resume
							? 'Resuming a native session. Only newer messages are forwarded.'
							: native
								? 'Start a native session if supported by this CLI.'
								: 'Using recent text from this thread.'}
					</DialogDescription>
					{!temporary && (
						<div className="space-y-2 rounded-md border border-border p-3 text-xs">
							<p>
								{!memory.native && 'Enable native memory to reuse this session across restarts. '}
								The CLI may keep a copy after you clear this chat. Attachments, team planning and
								excluded provider history use a fresh turn. Changing model, mode or checkout can
								start a new session.
							</p>
							<Button
								disabled={busy}
								size="sm"
								variant="outline"
								onClick={() => onChange(!memory.native)}
							>
								{memory.native ? 'Disconnect native memory' : 'Enable native memory'}
							</Button>
						</div>
					)}
					{usage && (
						<section className="space-y-2 rounded-md border border-border p-3 text-xs">
							<h3 className="font-medium">Last report for this configuration</h3>
							<dl className="grid grid-cols-2 gap-x-6 gap-y-2 tabular-nums">
								{readings.map(
									([label, count]) =>
										count !== undefined && (
											<div key={label} className="flex justify-between gap-2">
												<dt className="text-muted-foreground">{label}</dt>
												<dd>{count.toLocaleString()}</dd>
											</div>
										),
								)}
							</dl>
							{usage.inputTokens !== undefined && (
								<p className="text-muted-foreground">
									{provider === 'codex'
										? 'Latest model request. '
										: provider === 'claude'
											? 'Turn totals. '
											: ''}
									Input includes cache. Output includes reasoning.
								</p>
							)}
							{usage.replayBytes !== undefined && (
								<p>
									Local replay · {usage.replayBytes.toLocaleString()} bytes · {usage.replayMessages}{' '}
									messages
								</p>
							)}
						</section>
					)}
					<p className="text-xs text-muted-foreground">
						Eligible text before redaction and trimming · {items.length} messages. Files and tool
						output are excluded.
					</p>
					<ol className="max-h-[36vh] space-y-3 overflow-auto text-xs">
						{items.map((m) => (
							<li key={m.id}>
								<strong>
									{m.provider} · {m.role}
								</strong>
								<p className="whitespace-pre-wrap break-words font-mono">{m.text}</p>
							</li>
						))}
					</ol>
				</DialogContent>
			</Dialog>
		</>
	);
}
