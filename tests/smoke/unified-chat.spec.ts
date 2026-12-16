import { test, expect } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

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
