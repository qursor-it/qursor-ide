import { useAttentionStore } from './attentionStore';
import { retainedMessages, type NativeMemory } from '@components/chat/nativeMemory';
import { usePrefsStore } from '@store/prefsStore';
import { create } from 'zustand';
import type { ChatMessage, ChatSelection, ChatUsage, Project, TerminalStatus } from '@locus/types';
import type { ChatDelegate } from '@components/chat/delegates';
import { cmd, invoke } from '@lib/tauri';
import { desktopNotificationsOf, wantsYou } from '@lib/attention';
import { formatError } from '@lib/errors';

export type Conversation = NativeMemory & {
	id: string;
	projectId: string;
	updatedAt: number;
	title: string;
	selection: ChatSelection;
	messages: ChatMessage[];
	delegates?: ChatDelegate[];
	recovery?: string;
	draft?: string;
	busy?: boolean;
	error?: string | null;
	checkoutPath?: string;
	activeThread?: string;
	waiting?: boolean;
};
export function chatStatus(chat: Conversation): TerminalStatus {
	return chat.waiting ? 'waiting_input' : chat.busy ? 'working' : 'stopped';
}

export function matchesChat(chat: Conversation, project: string, query: string) {
	const contains = (text: string) => text.toLowerCase().includes(query);
	return (
		contains(chat.title) ||
		contains(project) ||
		chat.messages.some((m) => contains(m.text)) ||
		chat.delegates?.some((d) => d.messages.some((m) => contains(m.text)))
	);
}

// F32. Recheck after the same settle time as a terminal, including a fast follow-up.
const notices = new Map<string, ReturnType<typeof setTimeout>>();
function observeChat(id: string, prev: TerminalStatus, next: TerminalStatus) {
	const attention = useAttentionStore.getState();
	attention.observe(id, prev, next);
	clearTimeout(notices.get(id));
	notices.delete(id);
	if (attention.windowFocused || !wantsYou(prev, next)) return;
	const timer = setTimeout(async () => {
		try {
			if (!desktopNotificationsOf(await cmd.getSetting('desktopNotifications'))) return;
			const state = useAttentionStore.getState();
			const chat = useConversations.getState().chats[id];
			if (
				!chat ||
				state.windowFocused ||
				!state.unseen[id] ||
				chatStatus(chat) !== next ||
				notices.get(id) !== timer
			)
				return;
			await invoke('attention_show', {
				notice: {
					sessionId: id,
					terminalId: id,
					title: 'Locus · Unified Chat',
					body: next === 'waiting_input' ? 'A chat needs your approval.' : 'A chat has finished.',
				},
			});
		} catch (error) {
			console.warn('Chat notification failed', formatError(error));
		} finally {
			if (notices.get(id) === timer) notices.delete(id);
		}
	}, 1000);
	notices.set(id, timer);
}

type Row = Pick<Conversation, 'id' | 'title' | 'updatedAt' | 'projectId'> & { data: string };
interface State {
	chats: Record<string, Conversation>;
	open: string[];
	ready: boolean;
	error?: string;
	load: (projects: Project[]) => Promise<void>;
	create: (projectId: string, selection?: ChatSelection) => string;
	show: (id: string) => void;
	close: (id: string) => void;
	update: (id: string, patch: Partial<Conversation>) => void;
	remove: (id: string) => Promise<void>;
}
const empty: ChatSelection = { provider: 'codex', model: '', effort: '' };
const temporary = (id: string) => id.startsWith('folder-');
function memorySettings(thread: NativeMemory): NativeMemory {
	return {
		native: thread.native,
		initialMode: thread.initialMode === 'plan' ? 'plan' : undefined,
		includeHistory: thread.includeHistory !== false,
		links: thread.links,
	};
}

function usageReport(report: ChatUsage) {
	const usage: ChatUsage = { limit: null };
	for (const key of [
		'used',
		'limit',
		'inputTokens',
		'outputTokens',
		'cacheReadTokens',
		'cacheWriteTokens',
		'reasoningTokens',
		'replayBytes',
		'replayMessages',
	] as const) {
		const count = report[key];
		if (
			typeof count === 'number' &&
			Number.isSafeInteger(count) &&
			count >= (key === 'limit' ? 1 : 0)
		)
			usage[key] = count;
	}
	return usage;
}

function history(messages: ChatMessage[]) {
	return retainedMessages(messages).map(
		({ id, provider, model, role, text, usage, usageScope }) => {
			const message: ChatMessage = { id, provider, model, role, text };
			if (role === 'assistant' && usage) {
				message.usage = usageReport(usage);
				if (typeof usageScope === 'string') message.usageScope = usageScope;
			}
			return message;
		},
	);
}
export function serializeConversation(c: Conversation): Row {
	const { id, title, projectId, updatedAt, selection } = c;
	const delegates = c.delegates?.map((d) => ({
		batch: d.batch,
		recovery: d.recovery,
		id: d.id,
		selection: d.selection,
		checkoutPath: d.checkoutPath,
		...memorySettings(d),
		messages: history(d.messages),
	}));
	return {
		id,
		title,
		projectId,
		updatedAt,
		data: JSON.stringify({
			recovery: c.recovery,
			checkoutPath: c.checkoutPath,
			...memorySettings(c),
			selection,
			messages: history(c.messages),
			delegates,
		}),
	};
}
function recovered(text?: string) {
	return text
		? {
				draft: text,
				error:
					'Interrupted turn recovered. Check files and reattach any missing files before sending.',
			}
		: {};
}
function restore(row: Row): Conversation {
	const { data, ...meta } = row;
	const parsed = JSON.parse(data) as Conversation;
	if (!Array.isArray(parsed.messages) || !parsed.selection)
		throw new Error('Invalid conversation history');
	return {
		...meta,
		...recovered(parsed.recovery),
		selection: parsed.selection,
		checkoutPath: parsed.checkoutPath,
		...memorySettings(parsed),
		messages: history(parsed.messages),
		delegates: parsed.delegates?.map((d) => ({
			batch: d.batch,
			...recovered(d.recovery),
			id: d.id,
			selection: d.selection,
			checkoutPath: d.checkoutPath,
			...memorySettings(d),
			messages: history(d.messages),
		})),
	};
}
function titleOf(c: Conversation) {
	const text =
		c.messages.find((m) => m.role === 'user')?.text ||
		c.delegates?.find((d) => d.messages.length)?.messages[0]?.text ||
		c.recovery ||
		c.delegates?.find((d) => d.recovery)?.recovery;
	return Array.from(text?.trim().replace(/\s+/g, ' ') || 'New chat')
		.slice(0, 68)
		.join('');
}
let loading: Promise<void> | undefined;
let queue = Promise.resolve();
const pending = new Map<string, Conversation>();
function save(c: Conversation) {
	if (temporary(c.projectId)) return;
	pending.set(c.id, c);
	queue = queue
		.then(async () => {
			if (pending.get(c.id) !== c) return;
			pending.delete(c.id);
			await invoke('chat_save', { conversation: serializeConversation(c) });
		})
		.catch((e) => useConversations.setState({ error: formatError(e) }));
}
export const useConversations = create<State>((set, get) => ({
	chats: {},
	open: [],
	ready: false,
	async load(projects) {
		if (loading) return loading;
		loading = (async () => {
			try {
				const rows = await invoke<Row[]>('chat_list');
				const chats: Record<string, Conversation> = {};
				for (const row of rows) {
					try {
						chats[row.id] = restore(row);
					} catch {
						set({ error: 'A conversation could not be opened.' });
					}
				}
				for (const p of projects) {
					const id = `import-${p.id}`;
					const key = `locus.unifiedChat.v1.${p.id}`;
					const raw = localStorage.getItem(key);
					if (!raw || temporary(p.id) || localStorage.getItem(`${key}.imported`)) continue;
					try {
						const messages = history(JSON.parse(raw));
						if (!messages.length) continue;
						if (!chats[id]) {
							const c: Conversation = {
								id,
								projectId: p.id,
								title: '',
								updatedAt: Date.now(),
								messages,
								selection: { ...empty, provider: messages.at(-1)?.provider ?? 'codex' },
							};
							c.title = titleOf(c);
							await invoke('chat_save', { conversation: serializeConversation(c) });
							chats[id] = c;
						}
						localStorage.setItem(`${key}.imported`, '1');
					} catch (e) {
						set({ error: formatError(e) });
					}
				}
				set((s) => ({ chats: { ...chats, ...s.chats }, ready: true }));
			} catch (e) {
				loading = undefined;
				set({ ready: true, error: formatError(e) });
			}
		})();
		return loading;
	},
	create(projectId, selection) {
		const id = crypto.randomUUID();
		const recent = Object.values(get().chats)
			.filter((c) => c.projectId === projectId)
			.sort((a, b) => b.updatedAt - a.updatedAt)[0];
		const preferred = usePrefsStore.getState().chatProvider;
		const c = {
			id,
			projectId,
			updatedAt: Date.now(),
			title: 'New chat',
			messages: [],
			selection:
				selection ??
				(preferred === 'recent' ? (recent?.selection ?? empty) : { ...empty, provider: preferred }),
		};
		set((s) => ({ chats: { ...s.chats, [id]: c }, open: [...s.open, id] }));
		return id;
	},
	show(id) {
		if (get().chats[id] && !get().open.includes(id)) set((s) => ({ open: [...s.open, id] }));
	},
	close(id) {
		set((s) => ({ open: s.open.filter((k) => k !== id) }));
	},
	update(id, patch) {
		const before = get().chats[id];
		if (!before) return;
		const c = { ...before, ...patch };
		const prev = chatStatus(before);
		const next = chatStatus(c);
		if (prev !== next) observeChat(id, prev, next);
		const changed =
			c.recovery !== before.recovery ||
			c.native !== before.native ||
			c.initialMode !== before.initialMode ||
			c.includeHistory !== before.includeHistory ||
			c.links !== before.links ||
			c.checkoutPath !== before.checkoutPath ||
			c.messages !== before.messages ||
			c.selection !== before.selection ||
			c.delegates?.length !== before.delegates?.length ||
			c.delegates?.some((d, i) => {
				const prev = before.delegates?.[i];
				return (
					d.id !== prev?.id ||
					d.recovery !== prev.recovery ||
					d.native !== prev.native ||
					d.initialMode !== prev.initialMode ||
					d.includeHistory !== prev.includeHistory ||
					d.links !== prev.links ||
					d.checkoutPath !== prev.checkoutPath ||
					d.messages !== prev.messages ||
					d.selection !== prev.selection
				);
			});
		if (changed) {
			c.title = titleOf(c);
			c.updatedAt = Date.now();
			save(c);
		}
		set((s) => ({ chats: { ...s.chats, [id]: c } }));
	},
	async remove(id) {
		const c = get().chats[id];
		if (!c || c.busy) return;
		pending.delete(id);
		try {
			await queue;
			if (get().chats[id] !== c) return;
			if (!temporary(c.projectId)) await invoke('chat_delete', { id });
			const chats = { ...get().chats };
			delete chats[id];
			useAttentionStore.getState().forget(id);
			set((s) => ({ chats, open: s.open.filter((k) => k !== id) }));
		} catch (e) {
			set({ error: formatError(e) });
		}
	},
}));
