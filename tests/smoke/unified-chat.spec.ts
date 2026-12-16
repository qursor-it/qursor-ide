import { test, expect } from '@playwright/test';
import { fixtureOneProjectOneSession, fixtureWithUsage, installMockBridge } from './fixtures';

test('@smoke unified chat isolates history, shares only on request, and restores after reload', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: {
			codex: [{ id: 'one', name: 'One', efforts: ['high'] }],
			antigravity: [{ id: 'two', name: 'Two', efforts: [] }],
		},
		reply: 'Synthetic answer',
	};
	await installMockBridge(page, fixture);
	await page.goto('/');
	const open = async () => {
		await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
		await page.getByRole('button', { name: /Unified chat/ }).click();
	};
	await open();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Original task');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Synthetic answer')).toBeVisible();
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Antigravity' }).click();
	await input.fill('Separate message');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Synthetic answer')).toHaveCount(2);
	await input.fill('Now share');
	await chat.getByRole('button', { name: 'Share and send' }).click();
	await expect(chat.getByText('Synthetic answer')).toHaveCount(3);
	const turns = await page.evaluate(() =>
		(window.__LOCUS_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'chat_send')
			.map((c) => c.args?.turn as { history: unknown[]; shareHistory: boolean }),
	);
	expect(turns[1].history).toHaveLength(0);
	expect(turns[1].shareHistory).toBe(false);
	expect(turns[2].history).toHaveLength(4);
	expect(turns[2].shareHistory).toBe(true);
	await page.reload();
	await open();
	await expect(chat.getByText('Original task')).toBeVisible();
	await chat.getByRole('button', { name: 'Clear conversation' }).click();
	await page.getByRole('button', { name: 'Clear chat' }).click();
	await expect(chat.getByText('Original task')).toHaveCount(0);
});

test('@smoke rejected and stopped messages stay drafts and never enter a later turn', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: 'Finished', failure: 'Rejected by CLI' };
	await installMockBridge(page, fixture);
	await page.goto('/');
	await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
	await page.getByRole('button', { name: /Unified chat/ }).click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	const send = chat.getByRole('button', { name: 'Send', exact: true });
	await input.fill('Rejected draft');
	await send.click();
	await expect(input).toHaveValue('Rejected draft');
	await expect(chat.getByText(/Rejected by CLI/)).toBeVisible();
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) {
			delete mock.failure;
			mock.delayMs = 1500;
		}
	});
	await input.fill('Stopped draft');
	await send.click();
	await chat.getByRole('button', { name: 'Stop', exact: true }).click();
	await expect(chat.getByText(/Turn stopped/)).toBeVisible();
	await expect(input).toHaveValue('Stopped draft');
	await input.fill('Final');
	await send.click();
	await expect(chat.getByText('Finished')).toBeVisible();
	const last = await page.evaluate(
		() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === 'chat_send').at(-1)?.args
				?.turn as { history: unknown[] },
	);
	expect(last.history).toEqual([]);
});

test('@smoke Claude chat previews pasted images, renders code and sends attachments only once', async ({
	page,
	context,
}) => {
	await context.grantPermissions(['clipboard-read', 'clipboard-write']);
	const fixture = fixtureWithUsage();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'sonnet', name: 'Sonnet', efforts: ['medium', 'high'] }] },
		reply: [
			'Use a **150 ms** delay to keep the input responsive.',
			'```diff',
			'- const results = useSearch(query);',
			'+ const results = useSearch(useDebounce(query, 150));',
			'```',
			'Keep the previous results visible while the next request runs.',
			'```ts',
			'const showResults = results.length > 0;',
			'```',
		].join('\n'),
		usage: { used: 24000, limit: 200000 },
	};
	await installMockBridge(page, fixture);
	await page.goto('/');
	await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
	await page.getByRole('button', { name: /Unified chat/ }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Claude Code' }).click();
	await chat.getByRole('combobox', { name: 'Model' }).click();
	await page.getByRole('option', { name: 'Sonnet' }).click();
	await chat.getByRole('combobox', { name: 'Reasoning' }).click();
	await page.getByRole('option', { name: 'high' }).click();
	await expect(chat.getByLabel('Plan usage')).toContainText('62%');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('How can I make this search panel feel faster?');
	const png = await input.evaluate(async (el) => {
		const canvas = document.createElement('canvas');
		canvas.width = 360;
		canvas.height = 180;
		const c = canvas.getContext('2d');
		if (!c) throw new Error('Canvas unavailable');
		c.fillStyle = '#e2ebff';
		c.fillRect(0, 0, 360, 180);
		c.fillStyle = 'white';
		c.fillRect(24, 22, 312, 134);
		c.fillStyle = '#38589a';
		c.font = 'bold 17px sans-serif';
		c.fillText('Search projects', 44, 55);
		c.fillStyle = '#e8ecf5';
		c.fillRect(42, 70, 275, 32);
		c.fillStyle = '#445270';
		c.font = '14px sans-serif';
		c.fillText('Atlas', 54, 91);
		c.fillText('3 results', 44, 130);
		const data = canvas.toDataURL().split(',')[1];
		const file = await new Promise<File>((resolve, reject) =>
			canvas.toBlob((blob) =>
				!blob
					? reject(new Error('Missing blob'))
					: resolve(new File([blob], 'search.png', { type: 'image/png' })),
			),
		);
		const transfer = new DataTransfer();
		transfer.items.add(file);
		el.dispatchEvent(
			new ClipboardEvent('paste', { clipboardData: transfer, bubbles: true, cancelable: true }),
		);
		return data;
	});
	const preview = chat.getByRole('button', { name: 'Preview search.png' });
	await preview.click();
	await expect(page.getByRole('heading', { name: 'search.png' })).toBeVisible();
	await page.keyboard.press('Escape');
	await chat.getByLabel('Attach files').setInputFiles({
		name: 'SearchPanel.tsx',
		mimeType: 'text/plain',
		buffer: Buffer.from('const results = useSearch(query);'),
	});
	await expect(chat.getByRole('button', { name: 'Remove SearchPanel.tsx' })).toBeVisible();
	const send = chat.getByRole('button', { name: 'Send', exact: true });
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'unified-chat-attachments.png' });
	await send.click();
	await expect(chat.locator('code .text-primary').first()).toBeVisible({ timeout: 15000 });
	await expect(preview).toBeVisible();
	await chat.getByRole('button', { name: 'Copy code' }).first().click();
	expect(await page.evaluate(() => navigator.clipboard.readText())).toContain('+ const results');
	await input.fill('Show me the updated layout.');
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'unified-chat-claude.png' });
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Codex', exact: true }).click();
	await page.evaluate((data) => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) {
			mock.reply = 'Here is a preview.';
			mock.images = [{ name: 'result.png', mimeType: 'image/png', data }];
		}
	}, png);
	await chat.getByRole('button', { name: 'Share and send' }).click();
	await expect(chat.getByRole('button', { name: 'Preview result.png' })).toBeVisible();
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'unified-chat-result.png' });
	const state = await page.evaluate(() => ({
		turns: (window.__LOCUS_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'chat_send')
			.map((c) => c.args?.turn as { attachments: unknown[]; history: unknown[] }),
		saved: JSON.stringify(localStorage),
	}));
	expect(state.turns[0].attachments).toHaveLength(2);
	expect(state.turns[1].attachments).toEqual([]);
	expect(state.turns[1].history).toHaveLength(2);
	expect(JSON.stringify(state.turns[1].history)).not.toContain(png);
	expect(state.saved).not.toContain(png);
});

test('@smoke chat keeps attachments on failure and lets the user remove them', async ({ page }) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [] },
		reply: 'Unused',
		failure: 'This model does not accept images.',
	};
	await installMockBridge(page, fixture);
	await page.goto('/');
	await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
	await page.getByRole('button', { name: /Unified chat/ }).click();
	await page.setViewportSize({ width: 740, height: 640 });
	const chat = page.getByTestId('unified-chat');
	const file = chat.getByLabel('Attach files');
	await file.setInputFiles({
		name: 'invalid.bin',
		mimeType: 'application/octet-stream',
		buffer: Buffer.from([0, 5]),
	});
	await expect(chat.getByRole('alert')).toContainText('UTF-8');
	const screenshot = await chat.locator('header').screenshot();
	await file.setInputFiles({ name: 'toolbar.png', mimeType: 'image/png', buffer: screenshot });
	const remove = chat.getByRole('button', { name: 'Remove toolbar.png' });
	await expect(remove).toBeVisible();
	const send = chat.getByRole('button', { name: 'Send', exact: true });
	await send.click();
	await expect(chat.getByText('This model does not accept images.')).toBeVisible();
	await expect(remove).toBeVisible();
	await remove.click();
	await expect(send).toBeDisabled();
	await expect(chat.getByRole('img', { name: 'toolbar.png' })).toHaveCount(0);
});
