import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

test('@smoke native memory survives an attachment, but a failed resume requires manual recovery', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [] },
		reply: 'Received',
		usage: { used: 234, limit: 128000 },
	};
	await installMockBridge(page, fixture);
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('button', { name: 'Context and memory' }).click();
	await page.getByRole('button', { name: 'Enable native memory' }).click();
	await page.keyboard.press('Escape');
	const input = chat.getByRole('textbox', { name: 'Message' });
	const send = async (text: string) => {
		await input.fill(text);
		await input.press('Enter');
	};
	const turns = () =>
		page.evaluate(() =>
			window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_send').map((c) => c.args?.turn),
		);
	await send('Original');
	await expect(chat.getByText('Received', { exact: true })).toHaveCount(1);
	await chat.getByLabel('Attach files').setInputFiles({
		name: 'notes.txt',
		mimeType: 'text/plain',
		buffer: Buffer.from('private'),
	});
	await expect(chat.getByRole('button', { name: 'Remove notes.txt' })).toBeVisible();
	await send('With notes');
	await expect(chat.getByText('Received', { exact: true })).toHaveCount(2);
	const attachment = (await turns())?.at(-1);
	expect(attachment).toMatchObject({ native: false });
	expect(attachment).not.toHaveProperty('resume', 'fixture-session');
	await page.reload();
	await expect(chat.getByText('Received', { exact: true })).toHaveCount(2);
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) mock.failure = 'Session expired';
	});
	await send('Continue');
	await expect(chat.getByText(/Session expired/)).toBeVisible();
	await expect(input).toHaveValue('Continue');
	const failed = await turns();
	expect(failed).toHaveLength(1);
	expect(failed?.[0]).toMatchObject({
		native: true,
		contextWindow: 128000,
		resume: 'fixture-session',
		attachments: [],
		history: [{ text: 'With notes' }, { text: 'Received' }],
	});
	expect(JSON.stringify(failed)).not.toMatch(/notes\.txt|cHJpdmF0ZQ==|usageScope/);
	await page.evaluate(() => {
		const mock = window.__LOCUS_TEST__?.chatPreview;
		if (mock) delete mock.failure;
	});
	await input.press('Enter');
	await expect(chat.getByText('Received', { exact: true })).toHaveCount(3);
	const retried = (await turns())?.at(-1);
	expect(retried).not.toHaveProperty('resume', 'fixture-session');
	expect(retried).toMatchObject({
		history: [
			{ text: 'Original' },
			{ text: 'Received' },
			{ text: 'With notes' },
			{ text: 'Received' },
		],
	});
});
