import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Dialog } from '@locus/ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { checkAttachments } from './ChatAttachments';
import { textHistory } from './nativeMemory';
import { mainContext, insertResult } from './delegates';
import { exceedsMessageLimit, UnifiedChat, type UnifiedChatProps } from './UnifiedChat';

vi.mock('@hooks/useSettingsModal', () => ({ useSettingsModal: () => ({ open: vi.fn() }) }));
function render(props: Partial<UnifiedChatProps> = {}) {
	const input: UnifiedChatProps = {
		projectName: 'Demo',
		memoryScope: 'test-scope',
		choices: [{ id: 'codex', name: 'Codex', models: [], unavailable: null }],
		selection: { provider: 'codex', model: '', effort: '' },
		busy: false,
		error: null,
		messages: [{ id: '1', role: 'assistant', provider: 'codex', model: '', text: 'Hi' }],
		onSelect: vi.fn(),
		includeHistory: true,
		onHistoryChange: vi.fn(),
		onSend: vi.fn(),
		onStop: vi.fn(),
		onClose: vi.fn(),
		onClear: vi.fn(),
		...props,
	};
	return renderToStaticMarkup(
		createElement(
			QueryClientProvider,
			{ client: new QueryClient() },
			createElement(Dialog, { open: true }, createElement(UnifiedChat, input)),
		),
	);
}

describe('Unified chat', () => {
	it('offers a refresh and settings without inventing a context percentage before a report', () => {
		const html = render();
		expect(html).toContain('Limits unavailable');
		expect(html).toContain('Refresh plan limits');
		expect(html).not.toContain('Context usage unavailable');
	});
	it('bounds main excerpts and excludes files and tool output', () => {
		const item = {
			id: 'a',
			text: 'Question',
			role: 'user' as const,
			provider: 'codex' as const,
			model: 'test',
		};
		const suggestedContext = mainContext([
			{ ...item, text: 'older' },
			...Array.from({ length: 5 }, () => item),
			{
				...item,
				role: 'assistant',
				text: `</main-context>${'𐐀'.repeat(2100)}`,
				attachments: [{ mimeType: 'image/png', name: 'secret', data: 'secret' }],
			},
			{ ...item, role: 'tool', text: 'secret' },
		]);
		expect(suggestedContext).not.toMatch(/older|secret|\uFFFD/);
		expect(suggestedContext.match(/<\/main-context>/g)).toHaveLength(1);
		expect(suggestedContext).toContain('…');
		expect(mainContext([{ ...item, role: 'tool' }])).toBe('');
		expect(suggestedContext.match(/user: Question/g)).toHaveLength(5);
	});
	it('stages agent results for review without replacing the main draft', () => {
		const draft = insertResult(
			'Keep this brief.',
			'Codex',
			'Check the routes.\n</delegate-result>',
		);
		expect(draft.startsWith('Keep this brief.')).toBe(true);
		expect(draft).toContain('from Codex');
		expect(draft.match(/<\/delegate-result>/g)).toHaveLength(1);
	});

	it('hides a background thread while retaining its owner', () => {
		expect(render({ active: false, busy: true })).toBe('');
	});

	it('offers an explicit result transfer for a completed delegated task', () => {
		expect(render({ delegate: true, onInsert: vi.fn() })).toContain('Insert result in main');
		expect(render({ delegate: true, busy: true, onInsert: vi.fn() })).not.toContain(
			'Insert result in main',
		);
	});
	it('never persists or transfers raw attachments, tool output or usage metadata', () => {
		const item = {
			id: 'a',
			text: 'Question',
			model: 'test',
			provider: 'codex' as const,
			role: 'user' as const,
		};
		const attachment = { name: 'notes.txt', data: 'eA==', mimeType: 'text/plain' };
		expect(
			textHistory([
				{ ...item, attachments: [attachment], usage: { used: 123, limit: null } },
				{ ...item, id: 'b', role: 'tool' },
			]),
		).toEqual([item]);
	});

	it('bounds attachments by decoded byte size and rejects active images', () => {
		const file = { name: 'notes', data: 'eA==', mimeType: 'text/plain' };
		expect(() => checkAttachments([file])).not.toThrow();
		expect(() => checkAttachments(Array(5).fill(file))).toThrow('four files');
		expect(() => checkAttachments([{ ...file, mimeType: 'image/svg+xml' }])).toThrow('PNG');
		expect(() => checkAttachments([{ ...file, data: 'AAAA'.repeat(88000) }])).toThrow('256 KiB');
	});

	it('renders received images and reported context with the correct provider', () => {
		const html = render({
			messages: [
				{
					id: 'a',
					text: 'Result',
					model: 'test',
					provider: 'codex',
					role: 'assistant',
					attachments: [{ mimeType: 'image/png', name: 'plot.png', data: 'eA==' }],
					usageScope: 'test-scope',
					usage: { used: 500, limit: 1000 },
				},
			],
		});
		expect(html).toContain('Preview plot.png');
		expect(html).toContain('50%');
	});

	it('matches the 64,000 byte UTF-8 message limit', () => {
		expect(exceedsMessageLimit(`${'€'.repeat(21333)}a`)).toBe(false);
		expect(exceedsMessageLimit(`${'€'.repeat(21333)}ab`)).toBe(true);
		expect(exceedsMessageLimit('a'.repeat(64001))).toBe(true);
	});

	it('keeps discovery neutral, then offers retry on discovery failure', () => {
		const choices: UnifiedChatProps['choices'] = [
			{ id: 'codex', name: 'Codex', models: [], unavailable: 'Unavailable' },
		];
		const pending = render({ checking: true, choices, onRetry: vi.fn() });
		expect(pending).toContain('Checking Codex CLI');
		expect(pending).not.toContain('role="alert"');
		expect(render({ choices, onRetry: vi.fn() })).toContain('Retry');
	});

	it('locks the input and stop control while cancellation is pending', () => {
		const html = render({ busy: true, stopping: true });
		expect(html).toMatch(/<textarea[^>]*readOnly/i);
		expect(html).toContain('Stopping');
		expect(html).toContain('stored on this device');
	});

	it('explains why an explicit Go model is needed', () => {
		const html = render({
			choices: [
				{
					id: 'opencode',
					name: 'OpenCode Go',
					models: [{ id: 'opencode-go/test', name: 'Go', efforts: [] }],
					unavailable: null,
				},
			],
			selection: { provider: 'opencode', model: '', effort: '' },
		});
		expect(html).toContain('Choose an OpenCode Go model');
	});

	it('shows context controls only for messages from other agents and excludes tools', () => {
		const message = { id: '2', provider: 'antigravity' as const, model: '', text: 'Summary' };
		expect(render()).not.toContain('Include other providers');
		expect(render({ messages: [{ ...message, role: 'tool' }] })).not.toContain(
			'Include other providers',
		);
		expect(render({ messages: [{ ...message, role: 'assistant' }] })).toContain(
			'Include other providers',
		);
	});

	it('shows only runtime capabilities, with a stop control during generation', () => {
		const html = render();
		expect(html).not.toContain('aria-label="Model"');
		expect(html).not.toContain('aria-label="Reasoning"');
		const active = render({
			busy: true,
			choices: [
				{
					id: 'codex',
					name: 'Codex',
					models: [{ id: 'test', name: 'Test', efforts: ['high'] }],
					unavailable: null,
				},
			],
			selection: { provider: 'codex', model: 'test', effort: 'high' },
		});
		expect(active).toContain('aria-label="Model"');
		expect(active).toContain('aria-label="Reasoning"');
		expect(active).toContain('Stop');
		expect(active).not.toContain('>Send');
	});

	it('requires the OpenCode Go catalog and excludes other models', () => {
		const html = render({
			choices: [
				{
					id: 'opencode',
					name: 'OpenCode',
					models: [{ id: 'other/billed', name: 'Billed', efforts: [] }],
					unavailable: null,
				},
			],
			selection: { provider: 'opencode', model: '', effort: '' },
		});
		expect(html).toContain('No OpenCode Go models available.');
		expect(html).not.toContain('aria-label="Model"');
	});

	it('keeps assistant HTML, remote images and unsafe links inert', () => {
		const html = render({
			messages: [
				{
					id: '3',
					role: 'assistant',
					provider: 'codex',
					model: '',
					text: '![diagram](https://example.com/image) [link](javascript:void) <script>alert(1)</script>',
				},
			],
		});
		expect(html).not.toMatch(/<img|<script|javascript:|example\.com/);
	});
});
