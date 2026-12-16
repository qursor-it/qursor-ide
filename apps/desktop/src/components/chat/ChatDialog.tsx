import { Dialog, DialogContent } from '@locus/ui';
import type { ChatMessage, ChatProvider, ChatSelection, ChatChoice, Project } from '@locus/types';
import { Channel } from '@tauri-apps/api/core';
import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { invoke, isTauri } from '@lib/tauri';
import { formatError } from '@lib/errors';
import { UnifiedChat } from './UnifiedChat';

const names = { codex: 'Codex', opencode: 'OpenCode Go', antigravity: 'Antigravity' };
const providers: ChatProvider[] = ['codex', 'opencode', 'antigravity'];
type Chunk = { kind: 'text' | 'tool'; text: string };
const key = (id: string) => `locus.unifiedChat.v1.${id}`;
function load(project: string): ChatMessage[] {
	try {
		const history: unknown = JSON.parse(localStorage.getItem(key(project)) ?? '[]');
		return Array.isArray(history)
			? history.filter(
					(m): m is ChatMessage =>
						m &&
						typeof m.id === 'string' &&
						typeof m.text === 'string' &&
						typeof m.model === 'string' &&
						providers.includes(m.provider) &&
						['user', 'assistant', 'tool'].includes(m.role),
				)
			: [];
	} catch {
		return [];
	}
}
function cancel(requestId: string) {
	void invoke('chat_stop', { requestId }).catch(() => undefined);
}

export function ChatDialog({ project, close }: { project: Project; close: () => void }) {
	const projectId = project.id;
	const [messages, show] = useState(() => load(projectId));
	const [selection, select] = useState<ChatSelection>({
		provider: messages.at(-1)?.provider ?? 'codex',
		model: '',
		effort: '',
	});
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const pending = useRef<string | null>(null);
	const [stopping, setStopping] = useState(false);
	const stopped = useRef<string | null>(null);
	const provider = selection.provider;
	const query = useQuery({
		queryKey: ['unified-chat', projectId, provider],
		queryFn: async ({ signal }) => {
			const requestId = crypto.randomUUID();
			const stop = () => cancel(requestId);
			signal.addEventListener('abort', stop, { once: true });
			try {
				return await invoke<ChatChoice['models']>('chat_models', {
					projectId,
					provider,
					requestId,
				});
			} finally {
				signal.removeEventListener('abort', stop);
			}
		},
		retry: false,
		refetchOnWindowFocus: false,
		gcTime: 0,
	});
	const choices = providers.map((id) => ({
		id,
		name: names[id],
		models: id === provider ? (query.data ?? []) : [],
		unavailable:
			id !== provider
				? null
				: query.isFetching
					? 'Checking CLI…'
					: query.error
						? formatError(query.error)
						: null,
	}));
	useEffect(
		() => () => {
			if (pending.current) cancel(pending.current);
			pending.current = null;
		},
		[],
	);

	function save(next: ChatMessage[]) {
		try {
			if (!next.length) localStorage.removeItem(key(projectId));
			else {
				const recent = next.slice(-100);
				while (
					recent.length &&
					new TextEncoder().encode(JSON.stringify(recent)).length > 512 * 1024
				)
					recent.splice(0, 2);
				localStorage.setItem(key(projectId), JSON.stringify(recent));
				if (!recent.length) setError('This response is too large to keep on this device.');
			}
		} catch {
			setError('Local history could not be updated. Check available storage.');
			return false;
		}
		return true;
	}

	async function send(text: string, shareHistory: boolean) {
		if (pending.current) return false;
		const requestId = crypto.randomUUID();
		const { provider, model } = selection;
		const message = (role: ChatMessage['role'], body: string): ChatMessage => ({
			id: crypto.randomUUID(),
			role,
			provider,
			model,
			text: body,
		});
		const history = messages
			.filter((m) => m.role !== 'tool' && (shareHistory || m.provider === provider))
			.slice(-100);
		let next = [...messages, message('user', text)];
		let committed = false;
		setError(null);
		pending.current = requestId;
		setBusy(true);
		show(next);
		const onmessage = (chunk: Chunk) => {
			if (pending.current !== requestId || stopped.current === requestId) return;
			const last = next.at(-1);
			if (last?.role === 'assistant' && chunk.kind === 'text') {
				next = [...next.slice(0, -1), { ...last, text: last.text + chunk.text }];
			} else next = [...next, message(chunk.kind === 'tool' ? 'tool' : 'assistant', chunk.text)];
			show(next);
		};
		const stream = isTauri() ? new Channel<Chunk>(onmessage) : { onmessage };
		try {
			const [question, answer] = await invoke<[string, string]>('chat_send', {
				turn: { requestId, projectId, selection, text, history, shareHistory },
				stream,
			});
			if (pending.current !== requestId || stopped.current === requestId) return false;
			const completed = [
				...messages,
				message('user', question),
				message('assistant', answer),
			].slice(-100);
			committed = true;
			show(completed);
			save(completed);
			return true;
		} catch (e) {
			if (pending.current === requestId && stopped.current !== requestId) setError(formatError(e));
			return false;
		} finally {
			if (pending.current === requestId) {
				if (!committed) show(messages);
				if (stopped.current === requestId) {
					setError('Turn stopped. Your draft is ready to edit.');
				}
				pending.current = null;
				stopped.current = null;
				setStopping(false);
				setBusy(false);
			}
		}
	}

	async function stop() {
		const id = pending.current;
		if (!id || stopped.current === id) return;
		stopped.current = id;
		setStopping(true);
		try {
			await invoke('chat_stop', { requestId: id });
		} catch (e) {
			if (pending.current === id) {
				stopped.current = null;
				setStopping(false);
				setError(formatError(e));
			}
		}
	}
	function dismiss() {
		if (pending.current) {
			void stop();
			return;
		}
		close();
	}
	return (
		<Dialog
			open
			onOpenChange={(v) => {
				if (!v) dismiss();
			}}
		>
			<DialogContent
				hideClose
				className="flex h-[min(800px,90vh)] min-h-0 w-[min(960px,94vw)] max-w-none flex-col gap-0 overflow-hidden p-0"
				onInteractOutside={(event) => event.preventDefault()}
				onOpenAutoFocus={(event) => {
					const box = document.querySelector<HTMLElement>('[data-testid="unified-chat"] textarea');
					if (box) {
						event.preventDefault();
						box.focus();
					}
				}}
			>
				<UnifiedChat
					projectName={project.displayName}
					choices={choices}
					selection={selection}
					onSelect={(s) => {
						select(s);
						setError(null);
					}}
					messages={messages}
					busy={busy}
					error={error}
					onSend={send}
					stopping={stopping}
					checking={query.isFetching}
					onRetry={query.isError ? () => void query.refetch() : undefined}
					onStop={() => void stop()}
					onClose={dismiss}
					onClear={() => {
						setError(null);
						if (save([])) show([]);
					}}
				/>
			</DialogContent>
		</Dialog>
	);
}
