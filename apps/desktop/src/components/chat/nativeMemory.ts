import type { ChatMessage, ChatMode } from '@locus/types';
type NativeLink = { scope: string; id: string; cursor: string };
export type NativeMemory = {
	native?: boolean;
	links?: NativeLink[];
	initialMode?: ChatMode;
	includeHistory?: boolean;
};
export const archiveLimit = 500;
const candidateLimit = 100;

// ADR-0175: keep the original exchange together when trimming older pairs.
export function retainedMessages(messages: ChatMessage[], limit = archiveLimit) {
	const items = messages.filter((m) => m.role === 'user' || m.role === 'assistant');
	if (items.length <= limit) return items;
	const first = items.findIndex((m) => m.role === 'user');
	if (first < 0 || first >= items.length - limit) return items.slice(-limit);
	const initial = items.slice(first, first + 2);
	return [...initial, ...items.slice(initial.length - limit)];
}

export function textHistory(messages: ChatMessage[], limit = candidateLimit) {
	return retainedMessages(messages, limit).map(({ id, provider, model, role, text }) => ({
		id,
		provider,
		model,
		role,
		text,
	}));
}

export function latestUsage(messages: ChatMessage[], scope: string) {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		if (m.role === 'assistant' && m.usageScope === scope) return m.usage;
	}
}

export function contextWindow(messages: ChatMessage[], scope: string) {
	for (let i = messages.length - 1; i >= 0; i--) {
		const m = messages[i];
		const limit = m.usage?.limit;
		if (
			m.role === 'assistant' &&
			m.usageScope === scope &&
			limit &&
			limit > 0 &&
			Number.isSafeInteger(limit)
		)
			return limit;
	}
}

export function nativeContext(
	memory: NativeMemory,
	messages: ChatMessage[],
	scope: string,
	eligible: boolean,
) {
	const native = memory.native === true && eligible;
	const link = native ? memory.links?.find((l) => l.scope === scope) : undefined;
	const cursor = link?.id
		? messages.findIndex((m) => m.id === link.cursor && m.role === 'assistant')
		: -1;
	// The first exchange can precede a gap in a full archive (ADR-0175).
	if (
		cursor < 0 ||
		messages.length - cursor - 1 > candidateLimit ||
		(cursor < 2 && messages.length >= archiveLimit)
	)
		return { native, resume: undefined, recent: messages };
	return { native, resume: link?.id, recent: messages.slice(cursor + 1) };
}
