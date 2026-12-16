import type { ChatMessage } from '@locus/types';
export type NativeLink = { scope: string; id: string; cursor: string };
export type NativeMemory = { native?: boolean; links?: NativeLink[] };
export function nativeContext(
	memory: NativeMemory,
	messages: ChatMessage[],
	scope: string,
	eligible: boolean,
) {
	const native = !!memory.native && eligible;
	const link = native ? memory.links?.find((l) => l.scope === scope) : undefined;
	const cursor = link
		? messages.findIndex((m) => m.id === link.cursor && m.role === 'assistant')
		: -1;
	return { native, resume: cursor < 0 ? undefined : link?.id, recent: messages.slice(cursor + 1) };
}
