import { describe, expect, it } from 'vitest';
import { serializeConversation, type Conversation } from './conversations';
import type { ChatMessage } from '@locus/types';

describe('conversation storage', () => {
	it('excludes attachments, drafts, transient grants, tool output and live state across threads', () => {
		const message: ChatMessage = {
			id: 'one',
			provider: 'codex',
			role: 'assistant',
			model: 'test',
			text: 'kept',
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
		expect(saved.messages).toHaveLength(1);
		expect(saved.delegates[0].messages).toEqual(saved.messages);
		expect(saved.delegates[0].checkoutPath).toBe('/checkout');
	});
});
