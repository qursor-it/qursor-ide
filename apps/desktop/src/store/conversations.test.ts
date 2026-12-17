import { describe, expect, it } from 'vitest';
import { serializeConversation, type Conversation } from './conversations';
import type { ChatMessage } from '@locus/types';

describe('conversation storage', () => {
	it('excludes attachments, drafts, transient grants, tool output and live state across threads', () => {
		const report = {
			extra: 'private',
			used: 32,
			limit: 64000,
			inputTokens: 0,
			outputTokens: -1,
			replayBytes: 47,
		};
		const message: ChatMessage = {
			id: 'one',
			provider: 'codex',
			role: 'assistant',
			model: 'test',
			text: 'kept',
			usageScope: 'A',
			usage: report,
			attachments: [{ mimeType: 'image/png', name: 'private.png', data: 'AA==' }],
		};
		const selection = { provider: 'codex' as const, model: 'test', effort: '' };
		const messages: ChatMessage[] = [
			message,
			{ ...message, id: 'tool', role: 'tool', text: 'private' },
		];
		const c: Conversation = {
			id: 'chat',
			projectId: 'project',
			title: 'Example',
			initialMode: 'plan',
			includeHistory: false,
			updatedAt: 10,
			selection,
			messages,
			draft: 'private',
			busy: true,
			waiting: true,
			error: 'private',
			delegates: [{ id: 'a', messages, selection, draft: 'private', checkoutPath: '/checkout' }],
		};
		const row = serializeConversation(c);
		expect(row.data).not.toMatch(/private|AA==|attachments|draft|busy|waiting|error/);
		const saved = JSON.parse(row.data);
		expect(saved.initialMode).toBe('plan');
		expect(saved.includeHistory).toBe(false);
		expect(saved.messages).toHaveLength(1);
		expect(saved.messages[0].usage).toEqual({
			used: 32,
			limit: 64000,
			inputTokens: 0,
			replayBytes: 47,
		});
		expect(saved.messages[0].usageScope).toBe('A');
		expect(saved.delegates[0].messages).toEqual(saved.messages);
		expect(saved.delegates[0].checkoutPath).toBe('/checkout');
	});
});
