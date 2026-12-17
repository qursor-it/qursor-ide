import { expect, it } from 'vitest';
import type { ChatMessage } from '@locus/types';
import {
	latestUsage,
	contextWindow,
	nativeContext,
	retainedMessages,
	textHistory,
} from './nativeMemory';

const messages = Array.from({ length: 504 }, (_, i): ChatMessage => ({
	id: String(i),
	provider: 'codex',
	model: '',
	role: i % 2 ? 'assistant' : 'user',
	text: String(i),
}));

it('retains the original exchange and newest pairs independently for storage and replay', () => {
	const local = retainedMessages(messages);
	expect(local).toEqual([...messages.slice(0, 2), ...messages.slice(-498)]);
	expect(textHistory(local)).toEqual([...messages.slice(0, 2), ...messages.slice(-98)]);
});

it('only resumes eligible turns after a confirmed assistant reply in the same scope', () => {
	const memory = { native: true, links: [{ scope: 'A', id: 'session', cursor: '501' }] };
	const archived = retainedMessages(messages);
	expect(nativeContext(memory, archived, 'A', true)).toEqual({
		native: true,
		resume: 'session',
		recent: messages.slice(-2),
	});
	expect(nativeContext(memory, archived, 'A', false)).toEqual({
		native: false,
		resume: undefined,
		recent: archived,
	});
	expect(nativeContext(memory, archived, 'B', true).resume).toBeUndefined();
	expect(nativeContext(memory, messages.slice(0, 2), 'A', true).resume).toBeUndefined();
	expect(nativeContext({ ...memory, native: false }, archived, 'A', true).resume).toBeUndefined();
	const tooFar = { native: true, links: [{ scope: 'A', id: 'old', cursor: '3' }] };
	expect(nativeContext(tooFar, messages.slice(0, 106), 'A', true).resume).toBeUndefined();
	const beforeGap = { native: true, links: [{ scope: 'A', id: 'old', cursor: '1' }] };
	expect(nativeContext(beforeGap, archived, 'A', true).resume).toBeUndefined();
});

it('uses only a valid context limit from the same configuration', () => {
	const reply = { ...messages[1], usageScope: 'A', usage: { used: 100, limit: 128000 } };
	const reports = [reply, { ...reply, usageScope: 'B', usage: { limit: 200000 } }];
	expect(contextWindow(reports, 'A')).toBe(128000);
	expect(latestUsage(reports, 'A')).toEqual(reply.usage);
	const compacted = { ...reply, usage: { limit: null, replayBytes: 0 } };
	expect(latestUsage([...reports, compacted], 'A')?.used).toBeUndefined();
	expect(contextWindow(reports, 'C')).toBeUndefined();
	expect(contextWindow([{ ...reply, usage: { limit: -1 } }], 'A')).toBeUndefined();
});
