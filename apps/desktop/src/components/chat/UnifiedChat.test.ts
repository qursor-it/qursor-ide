import { Dialog } from '@locus/ui';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { exceedsMessageLimit, UnifiedChat, type UnifiedChatProps } from './UnifiedChat';

function render(props: Partial<UnifiedChatProps> = {}) {
	const input: UnifiedChatProps = {
		projectName: 'Demo',
		choices: [{ id: 'codex', name: 'Codex', models: [], unavailable: null }],
		selection: { provider: 'codex', model: '', effort: '' },
		busy: false,
		error: null,
		messages: [{ id: '1', role: 'assistant', provider: 'codex', model: '', text: 'Hi' }],
		onSelect: vi.fn(),
		onSend: vi.fn(),
		onStop: vi.fn(),
		onClose: vi.fn(),
		onClear: vi.fn(),
		...props,
	};
	return renderToStaticMarkup(
		createElement(Dialog, { open: true }, createElement(UnifiedChat, input)),
	);
}

describe('Unified chat', () => {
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

	it('shows explicit sharing only for messages from other agents and excludes tools', () => {
		const message = { id: '2', provider: 'antigravity' as const, model: '', text: 'Summary' };
		expect(render()).not.toContain('Share and send');
		expect(render({ messages: [{ ...message, role: 'tool' }] })).not.toContain('Share and send');
		expect(render({ messages: [{ ...message, role: 'assistant' }] })).toContain('Share and send');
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
