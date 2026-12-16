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
import { nativeContext, type NativeMemory } from './nativeMemory';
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
	temporary: boolean;
}) {
	const [open, setOpen] = useState(false);
	const excluded = !include && messages.some((m) => m.provider !== provider);
	const { native, resume, recent } = nativeContext(
		memory,
		messages,
		scope,
		!attached && !excluded && !temporary,
	);
	const items = recent.filter((m) => m.role !== 'tool' && (include || m.provider === provider));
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
				<DialogContent>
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
								Native memory lets the CLI retain a separate transcript on disk, even after clearing
								this chat. Attachments and excluded provider history use a fresh turn. Changing
								model, mode or checkout can start a new session.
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
					<p className="text-xs text-muted-foreground">
						Recent text before redaction and the 32 KB limit · {items.length} messages. Files and
						tool output are excluded.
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
