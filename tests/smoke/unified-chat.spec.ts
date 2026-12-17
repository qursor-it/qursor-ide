import { test, expect } from '@playwright/test';
import {
	FOO_ID,
	fixtureOneProjectOneSession,
	fixtureWithUsage,
	installMockBridge,
} from './fixtures';

test('@smoke unified chat continues across providers, supports isolated sends, and restores after reload', async ({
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
		await page.getByRole('button', { name: 'Start chat' }).click();
	};
	await open();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Original task');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Synthetic answer')).toBeVisible();
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Antigravity' }).click();
	await chat.getByRole('button', { name: /Include other providers/ }).click();
	await input.fill('Separate message');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Synthetic answer')).toHaveCount(2);
	await chat.getByRole('button', { name: /Include other providers/ }).click();
	await input.fill('Now share');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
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
	await chat.getByRole('button', { name: /Include other providers/ }).click();
	await page.reload();
	await expect(chat.getByRole('button', { name: /Include other providers/ })).toHaveAttribute(
		'aria-pressed',
		'false',
	);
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
	await page.getByRole('button', { name: 'Start chat' }).click();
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
	const profile = fixture.usage?.find((item) => item.agent === 'claude');
	if (profile) profile.source = 'claudeChat';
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
	await page.getByRole('button', { name: 'Start chat' }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Claude Code' }).click();
	await chat.getByRole('combobox', { name: 'Model' }).click();
	await page.getByRole('option', { name: 'Sonnet' }).click();
	await chat.getByRole('combobox', { name: 'Reasoning' }).click();
	await page.getByRole('option', { name: 'high' }).click();
	await expect(chat.getByLabel('Plan usage')).toContainText('62%');
	await expect(chat.getByLabel('Plan usage')).toContainText('31%');
	if (process.env.PLAN_CAPTURE)
		await chat.getByLabel('Plan usage').screenshot({ path: process.env.PLAN_CAPTURE });
	await expect(chat.getByLabel('Context usage unavailable')).toHaveCount(0);
	await chat.getByRole('button', { name: 'Refresh plan limits' }).click();
	await expect
		.poll(() =>
			page.evaluate(() => window.__LOCUS_TEST_CALLS__?.some((c) => c.name === 'refresh_usage')),
		)
		.toBe(true);
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'chat-plan-limits.png' });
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
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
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

test('@smoke delegated work runs in the background and returns only a reviewed draft', async ({
	page,
}) => {
	const fixture = fixtureWithUsage();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'sonnet', name: 'Sonnet', efforts: ['high'] }] },
		reply: 'Use a debounced query.',
	};
	await installMockBridge(page, fixture);
	await page.goto(`/#/projects/${FOO_ID}`);
	const create = page.getByRole('button', { name: 'New chat', exact: true }).first();
	await create.click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	const send = chat.getByRole('button', { name: 'Send', exact: true });
	await input.fill('Plan a search panel');
	await send.click();
	await expect(chat.getByText('Use a debounced query.')).toBeVisible();
	await input.fill('Preserve keyboard navigation.');
	await page.getByRole('button', { name: 'Delegate', exact: true }).click();
	await expect(input).toHaveValue('');
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Claude Code' }).click();
	await chat.getByRole('combobox', { name: 'Model' }).click();
	await page.getByRole('option', { name: 'Sonnet' }).click();
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) {
			mock.reply = 'Cancel obsolete requests when the search term changes.';
			mock.delayMs = 3500;
		}
	});
	await input.fill('Review search concurrency');
	await send.click();
	await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Main chat', exact: true }).click();
	await expect(input).toHaveValue('Preserve keyboard navigation.');
	const original = page.url();
	await create.click();
	await expect(page).not.toHaveURL(original);
	await expect(input).toHaveValue('');
	await input.fill('Draft in a separate chat');
	await page
		.getByTestId('session-tabs')
		.getByRole('tab', { name: /Plan a search panel/ })
		.click();
	await expect(page).toHaveURL(original);
	await expect(input).toHaveValue('Preserve keyboard navigation.');
	await page.getByRole('button', { name: /Agent 1 .*Claude Code/ }).click();
	const insert = chat.getByRole('button', { name: 'Insert result in main' });
	await expect(insert).toBeVisible({ timeout: 10000 });
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-delegate.png' });
	await insert.click();
	await expect(input).toHaveValue(/Preserve keyboard navigation\.[\s\S]*Cancel obsolete requests/);
	const turns = await page.evaluate(() =>
		(window.__LOCUS_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'chat_send')
			.map((c) => c.args?.turn),
	);
	expect(turns).toHaveLength(2);
	expect(turns[1]).toMatchObject({
		selection: { provider: 'claude', model: 'sonnet' },
		history: [],
		shareHistory: false,
	});
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-handoff.png' });
	await page.reload();
	await page.getByRole('button', { name: /Agent 1 .*Claude Code/ }).click();
	await expect(insert).toBeVisible();
});

test('@smoke legacy project history is imported once and stays cleared after reload', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: 'Unused' };
	await installMockBridge(page, fixture);
	await page.addInitScript((id) => {
		const key = `locus.unifiedChat.v1.${id}`;
		if (!localStorage.getItem(key))
			localStorage.setItem(
				key,
				JSON.stringify([
					{
						id: 'original',
						provider: 'codex',
						role: 'user',
						text: 'Previous conversation',
						model: '',
					},
				]),
			);
	}, FOO_ID);
	await page.goto(`/#/projects/${FOO_ID}/chats/import-${FOO_ID}`);
	const chat = page.getByTestId('unified-chat');
	await expect(chat.getByText('Previous conversation')).toBeVisible();
	await chat.getByRole('button', { name: 'Clear conversation' }).click();
	await page.getByRole('button', { name: 'Clear chat' }).click();
	await expect(chat.getByText('Previous conversation')).toHaveCount(0);
	await page.reload();
	await expect(chat).toBeVisible();
	await expect(chat.getByText('Previous conversation')).toHaveCount(0);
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
	await page.getByRole('button', { name: 'Start chat' }).click();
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

test('@smoke delegates can stage context, reuse the last model and stop together', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'sonnet', name: 'Sonnet', efforts: [] }] },
		reply: 'Use a debounced query.',
	};
	await installMockBridge(page, fixture);
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	const send = chat.getByRole('button', { name: 'Send', exact: true });
	const delegate = page.getByRole('button', { name: 'Delegate', exact: true });
	await input.fill('Plan a search panel');
	await send.click();
	await expect(chat.getByText('Use a debounced query.')).toBeVisible();
	await delegate.click();
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Claude Code' }).click();
	await chat.getByRole('combobox', { name: 'Model' }).click();
	await page.getByRole('option', { name: 'Sonnet' }).click();
	await input.fill('Review the plan.');
	const include = chat.getByRole('button', { name: 'Include main context' });
	await include.click();
	await expect(include).toBeDisabled();
	await expect(input).toHaveValue(
		/^Review the plan.[\s\S]*user: Plan a search panel[\s\S]*assistant: Use a debounced query/,
	);
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-context.png' });
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) mock.delayMs = 6000;
	});
	await send.click();
	await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
	await delegate.click();
	await expect(input).toHaveValue('');
	await expect(chat.getByRole('combobox', { name: 'Model' })).toContainText('Sonnet');
	await input.fill('Write test cases');
	await send.click();
	const stop = page.getByRole('button', { name: 'Stop all', exact: true });
	await stop.click();
	await expect(stop).toBeHidden({ timeout: 10000 });
	await expect(chat.getByText(/Turn stopped/)).toBeVisible({ timeout: 10000 });
	await expect(input).toHaveValue('Write test cases');
	await page.getByRole('button', { name: /Agent 1 .*Claude Code/ }).click();
	await expect(chat.getByText(/Turn stopped/)).toBeVisible();
	await expect(input).toHaveValue(/^Review the plan/);
	const calls = await page.evaluate(() =>
		window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_send').map((c) => c.args?.turn),
	);
	expect(calls).toHaveLength(3);
	expect(calls?.[1]).toMatchObject({
		history: [],
		text: expect.stringContaining('Plan a search panel'),
	});
	expect(calls?.[2]).toMatchObject({
		history: [],
		text: 'Write test cases',
		selection: { provider: 'claude', model: 'sonnet' },
	});
});

test('@smoke Claude Haiku medium to Codex retains BANANA with Enter and the reply returns with Send', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: {
			codex: [],
			claude: [{ id: 'haiku', name: 'Haiku 5.5', efforts: ['low', 'medium', 'high'] }],
		},
		reply: 'Ok, ricordato.',
	};
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const choose = async (label: string, name: string) => {
		await chat.getByRole('combobox', { name: label }).click();
		await page.getByRole('option', { name, exact: true }).click();
	};
	await choose('Agent', 'Claude Code');
	await choose('Model', 'Haiku 5.5');
	await choose('Reasoning', 'medium');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Ricordati la parola BANANA');
	await input.press('Enter');
	await expect(chat.getByText('Ok, ricordato.')).toBeVisible();
	await choose('Agent', 'Codex');
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) mock.reply = 'La parola era BANANA.';
	});
	await input.fill('Quale era la parola?');
	await input.press('Enter');
	await expect(chat.getByText('La parola era BANANA.')).toBeVisible();
	await choose('Agent', 'Claude Code');
	await input.fill('E adesso?');
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'unified-chat-terminal.png' });
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('La parola era BANANA.')).toHaveCount(2);
	const turns = await page.evaluate(() =>
		(window.__LOCUS_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'chat_send')
			.map((c) => c.args?.turn),
	);
	expect(turns[0]).toMatchObject({
		selection: { provider: 'claude', model: 'haiku', effort: 'medium' },
	});
	expect(turns[1]).toMatchObject({
		selection: { provider: 'codex' },
		shareHistory: true,
		history: [{ text: 'Ricordati la parola BANANA' }, { text: 'Ok, ricordato.' }],
	});
	expect(turns[2]).toMatchObject({
		shareHistory: true,
		history: expect.arrayContaining([
			expect.objectContaining({ provider: 'codex', text: 'La parola era BANANA.' }),
		]),
	});
});

test('@smoke Esc and Ctrl+C release hung turns and edit last restores only the completed exchange', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: 'Late reply', delayMs: 60000 };
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	for (const key of ['Escape', 'Control+c']) {
		await input.fill('Recover ' + key);
		await input.press('Enter');
		await expect(chat.getByRole('button', { name: 'Stop', exact: true })).toBeVisible();
		await page.keyboard.press(key);
		await expect(input).toHaveValue('Recover ' + key, { timeout: 2000 });
		await expect(input).toBeEditable();
		await expect(chat.getByText(/Turn stopped/)).toBeVisible();
	}
	expect(
		await page.evaluate(() => window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_stop')),
	).toHaveLength(2);
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) {
			mock.delayMs = 0;
			mock.reply = 'New reply';
		}
	});
	await input.fill('Completed');
	await input.press('Enter');
	await expect(chat.getByText('New reply')).toBeVisible();
	await chat.getByRole('button', { name: 'Edit last message' }).click();
	await page.getByRole('button', { name: 'Restore draft' }).click();
	await expect(input).toHaveValue('Completed');
	await expect(chat.getByText('New reply')).toHaveCount(0);
	await input.fill('Replacement');
	await input.press('Enter');
	await expect(chat.getByText('New reply')).toBeVisible();
	const last = await page.evaluate(
		() => window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_send').at(-1)?.args?.turn,
	);
	expect(last).toMatchObject({ history: [], text: 'Replacement' });
});

test('@smoke extended access requires confirmation and survives a restart across providers', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'default', name: 'Claude', efforts: [] }] },
		reply: 'Done',
		delayMs: 1200,
	};
	await installMockBridge(page, fixture);
	await page.addInitScript(() => {
		if (!localStorage.getItem('locus.mock.autonomy'))
			localStorage.setItem('locus.mock.autonomy', 'null');
	});
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	await expect(chat.getByTestId('chat-mode')).toHaveCount(0);
	if (process.env.CHAT_ACCESS_CAPTURE)
		await page
			.getByRole('dialog', { name: 'Enable extended access for all chats?' })
			.screenshot({ path: process.env.CHAT_ACCESS_CAPTURE });
	await page.getByRole('button', { name: 'Enable extended access' }).click();
	const input = chat.getByRole('textbox', { name: 'Message' });
	await page.setViewportSize({ width: 1920, height: 900 });
	await input.fill('Check project files');
	await input.press('Enter');
	const log = chat.getByRole('log');
	await expect(log.getByTestId('turn-activity')).toBeVisible();
	const width = await chat.evaluate((el) => el.clientWidth);
	expect(await log.evaluate((el) => el.clientWidth)).toBeGreaterThan(width - 60);
	expect(await input.evaluate((el) => el.clientWidth)).toBeGreaterThan(width - 120);
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'full-access.png' });
	await expect(chat.getByText('Done', { exact: true })).toBeVisible();
	await expect(log.getByTestId('turn-activity')).toHaveCount(0);
	expect(
		await page.evaluate(
			() => window.__LOCUS_TEST_CALLS__?.find((c) => c.name === 'chat_send')?.args?.turn,
		),
	).toMatchObject({ mode: 'full' });
	await page.reload();
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'Claude Code' }).click();
	await input.fill('Read the project');
	await input.press('Enter');
	await expect(chat.getByText('Done', { exact: true })).toHaveCount(2);
	expect(
		await page.evaluate(
			() => window.__LOCUS_TEST_CALLS__?.find((c) => c.name === 'chat_send')?.args?.turn,
		),
	).toMatchObject({ mode: 'auto', autonomous: true });
});

test('@smoke OpenCode progress expires, recovers the draft and ignores late replies', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [], opencode: [{ id: 'opencode-go/demo', name: 'Demo', efforts: [] }] },
		reply: 'Late answer',
		delayMs: 110000,
		statuses: ['Connecting to CLI', 'Opening session', 'Waiting for a response'],
	};
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('combobox', { name: 'Agent' }).click();
	await page.getByRole('option', { name: 'OpenCode Go' }).click();
	await chat.getByRole('combobox', { name: 'Model' }).click();
	await page.getByRole('option', { name: 'Demo' }).click();
	const input = chat.getByRole('textbox', { name: 'Message' });
	await page.clock.install();
	await input.fill('Quali erano le parole?');
	await input.press('Enter');
	const activity = chat.getByTestId('turn-activity');
	await expect(activity.locator('summary')).toContainText('Waiting for a response');
	await activity.locator('summary').click();
	await expect(activity.getByText('Opening session')).toBeVisible();
	await page.clock.fastForward(20000);
	await expect(activity).toContainText('No update for');
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'unified-chat-activity.png' });
	await page.clock.fastForward(71000);
	await expect(activity).toHaveCount(0);
	await expect(input).toHaveValue('Quali erano le parole?');
	await expect(chat.getByRole('alert')).toContainText('No response for 90 seconds');
	await page.clock.fastForward(21000);
	await expect(chat.getByText('Late answer')).toHaveCount(0);
	await expect(input).toBeEditable();
	expect(
		await page.evaluate(() => window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_stop')),
	).toHaveLength(1);
});

test('@smoke queue reorders follow-ups and steers only the current Codex turn', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: 'Done', delayMs: 8000 };
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Start');
	await input.press('Enter');
	await expect(chat.getByRole('button', { name: 'Queue' })).toBeVisible();
	await input.fill('Correct course');
	await chat.getByRole('button', { name: 'Steer' }).click();
	await expect(input).toHaveValue('');
	for (const t of ['First', 'Second']) {
		await input.fill(t);
		await input.press('Enter');
	}
	await chat.getByRole('button', { name: 'Move up' }).last().click();
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) mock.delayMs = 5;
	});
	if (process.env.CHAT_CAPTURE) await chat.screenshot({ path: 'unified-chat-queue.png' });
	await expect(chat.getByText('Done', { exact: true })).toHaveCount(3, { timeout: 16000 });
	const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
	expect(
		calls.filter((c) => c.name === 'chat_send').map((c) => (c.args?.turn as { text: string }).text),
	).toEqual(['Start', 'Second', 'First']);
	expect(calls.find((c) => c.name === 'chat_steer')?.args?.text).toBe('Correct course');
});

test('@smoke native memory resumes after reload and sends only the other provider delta', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'default', name: 'Claude', efforts: [] }] },
		usage: {
			used: 124,
			limit: 32768,
			inputTokens: 110,
			cacheReadTokens: 72,
			outputTokens: 14,
			replayBytes: 0,
			replayMessages: 0,
		},
		reply: 'Received',
	};
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const memory = chat.getByRole('button', { name: 'Context and memory' });
	await memory.click();
	await page.getByRole('button', { name: 'Enable native memory' }).click();
	await page.keyboard.press('Escape');
	const send = async (text: string, count: number) => {
		const input = chat.getByRole('textbox', { name: 'Message' });
		await input.fill(text);
		await input.press('Enter');
		await expect(chat.getByText('Received', { exact: true })).toHaveCount(count);
	};
	const planInput = chat.getByRole('textbox', { name: 'Message' });
	await planInput.fill('/plan');
	await planInput.press('Enter');
	await send('Original', 1);
	await page.reload();
	await expect(chat.getByTestId('chat-plan')).toHaveText('Plan');
	await expect(chat.getByText('Received')).toBeVisible();
	for (const [i, name] of ['Claude Code', 'Codex'].entries()) {
		await chat.getByRole('combobox', { name: 'Agent' }).click();
		await page.getByRole('option', { name, exact: true }).click();
		if (name === 'Codex') {
			await memory.click();
			await expect(page.getByText(/Resuming a native session/)).toBeVisible();
			await expect(page.getByText('Local replay · 0 bytes · 0 messages')).toBeVisible();
			await expect(page.getByText('Cache read').locator('..')).toContainText('72');
			if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-memory.png' });
			await page.keyboard.press('Escape');
		}
		await send(name + ' question', i + 2);
	}
	const turns = await page.evaluate(() =>
		window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_send').map((c) => c.args?.turn),
	);
	expect(turns?.at(-1)).toMatchObject({
		native: true,
		resume: 'fixture-session',
		contextWindow: 32768,
		history: [{ text: 'Claude Code question' }, { text: 'Received' }],
	});
});

test('@smoke compact requires confirmation before touching a native Codex session', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: 'Context ready' };
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('button', { name: 'Context and memory' }).click();
	await page.getByRole('button', { name: 'Enable native memory' }).click();
	await page.keyboard.press('Escape');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Start a session');
	await input.press('Enter');
	await expect(chat.getByText('Context ready')).toBeVisible();
	await input.fill('/compact');
	await input.press('Enter');
	const dialog = page.getByRole('dialog', { name: 'Compact this Codex session?' });
	await dialog.getByRole('button', { name: 'Cancel' }).click();
	const turns = () =>
		page.evaluate(() =>
			window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_send').map((c) => c.args?.turn),
		);
	expect(await turns()).toHaveLength(1);
	await input.press('Enter');
	await dialog.getByRole('button', { name: 'Compact session' }).click();
	await expect
		.poll(async () => (await turns())?.at(-1))
		.toMatchObject({ compact: true, resume: 'fixture-session', history: [] });
});

test('@smoke review confirms selected files, fork and rewind keep separate chat histories', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [] },
		reply: 'Updated',
		checkpoint: {
			cwd: '/repo',
			files: [
				{ path: 'app.ts', diff: '-old\n+new', restorable: true },
				{ path: 'other.ts', diff: '-a\n+b', restorable: false },
			],
		},
	};
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const url = page.url();
	const input = chat.getByRole('textbox', { name: 'Message' });
	for (const [i, t] of ['First task', 'Second task'].entries()) {
		await input.fill(t);
		await input.press('Enter');
		await expect(chat.getByText('Updated', { exact: true })).toHaveCount(i + 1);
	}
	await chat.getByRole('button', { name: 'Review changes' }).last().click();
	await expect(page.getByText('Review only')).toBeVisible();
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-review.png' });
	await page.getByRole('button', { name: 'Undo changes to app.ts' }).click();
	expect(
		await page.evaluate(() =>
			window.__LOCUS_TEST_CALLS__?.some((c) => c.name === 'chat_checkpoint_restore'),
		),
	).toBe(false);
	await page.getByRole('button', { name: 'Confirm undo' }).click();
	await expect(page.getByText(/Restored app.ts/)).toBeVisible();
	expect(
		await page.evaluate(
			() =>
				window.__LOCUS_TEST_CALLS__?.find((c) => c.name === 'chat_checkpoint_restore')?.args?.paths,
		),
	).toEqual(['app.ts']);
	await page.keyboard.press('Escape');
	await chat.getByRole('button', { name: 'Fork chat here' }).first().click();
	await expect(page).not.toHaveURL(url);
	await expect(chat.getByText('First task')).toBeVisible();
	await expect(chat.getByText('Second task')).toHaveCount(0);
	await page.goto(url);
	await expect(chat.getByText('Second task')).toBeVisible();
	await chat.getByRole('button', { name: 'Rewind conversation here' }).click();
	await page.getByRole('button', { name: 'Rewind', exact: true }).click();
	await expect(chat.getByText('Second task')).toHaveCount(0);
});

test('@smoke team briefs require review, serialize Auto and collect replies without sending', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'default', name: 'Claude', efforts: [] }] },
		reply: 'Task completed',
		delayMs: 1100,
	};
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('@codex Analyze data access\n@claude Review the interface');
	await input.press('Enter');
	const run = page.getByRole('button', { name: 'Run team' });
	await expect(run).toBeVisible();
	const sends = () =>
		page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'chat_send')
				.map((c) => c.args?.turn),
		);
	expect(await sends()).toHaveLength(0);
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-team.png' });
	await run.click();
	await expect(page.getByText('Queued', { exact: true })).toBeVisible();
	const collect = page.getByRole('button', { name: 'Collect results' });
	await expect(collect).toBeEnabled({ timeout: 15000 });
	await collect.click();
	await expect(input).toHaveValue(/Codex[\s\S]*Claude Code/);
	expect(await sends()).toMatchObject([
		{ text: 'Analyze data access', selection: { provider: 'codex' } },
		{ text: 'Review the interface', selection: { provider: 'claude' } },
	]);
});
test('@smoke planner proposes tasks in Plan mode without launching them and prompt recall works', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: '@codex Review files' };
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const input = page.getByTestId('unified-chat').getByRole('textbox', { name: 'Message' });
	await input.fill('/team Review the project');
	await input.press('Enter');
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	const turns = await page.evaluate(() =>
		(window.__LOCUS_TEST_CALLS__ ?? [])
			.filter((c) => c.name === 'chat_send')
			.map((c) => c.args?.turn),
	);
	expect(turns).toMatchObject([{ mode: 'plan' }]);
	await input.press('ArrowUp');
	await expect(input).toHaveValue(/Review the project/);
});

test('@smoke interrupted chat restores the accepted prompt without resending', async ({ page }) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = { models: { codex: [] }, reply: 'Late', delayMs: 60000 };
	await installMockBridge(page, fixture);
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const input = page.getByTestId('unified-chat').getByRole('textbox', { name: 'Message' });
	await input.fill('/team Recover interrupted');
	await input.press('Enter');
	await expect
		.poll(() =>
			page.evaluate(() =>
				(window.__LOCUS_TEST_CALLS__ ?? []).some(
					(c) => c.name === 'chat_save' && JSON.stringify(c.args).includes('Recover interrupted'),
				),
			),
		)
		.toBe(true);
	await page.reload();
	await expect(input).toHaveValue('/team Recover interrupted');
	await expect(page.getByText(/Interrupted turn recovered/)).toBeVisible();
	expect(
		await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).some((c) => c.name === 'chat_send'),
		),
	).toBe(false);
});
