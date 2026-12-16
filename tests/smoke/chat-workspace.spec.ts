import { test, expect } from '@playwright/test';
import { fixtureFileTreeTwoSessions, installMockBridge, FOO_ID } from './fixtures';
test('@smoke a one-time folder passes its cwd and agent without registering a project', async ({
	page,
}) => {
	const folderPick = '/home/alice/code/untracked';
	await installMockBridge(page, {
		...fixtureFileTreeTwoSessions(),
		folderPick,
		chatPreview: { models: { codex: [] }, reply: 'Finished' },
	});
	await page.goto('/');
	await page.getByRole('button', { name: 'New chat', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByText('Open folder once').click();
	await expect(dialog).toContainText(folderPick);
	await dialog.getByRole('button', { name: 'Start chat' }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('textbox', { name: 'Message' }).fill('Inspect this folder');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Finished')).toBeVisible();
	const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
	expect(calls.some((c) => c.name === 'add_project')).toBe(false);
	expect(calls.find((c) => c.name === 'chat_send')?.args?.turn).toMatchObject({
		folderPath: folderPick,
		selection: { provider: 'codex' },
	});
	expect(calls.some((c) => c.name === 'chat_save')).toBe(false);
});
test('@smoke a session preview can split and return to Main chat', async ({ page }) => {
	await installMockBridge(page, fixtureFileTreeTwoSessions());
	await page.goto(`/#/projects/${FOO_ID}/sessions/session-uuid-001`);
	await page.getByRole('button', { name: 'Toggle file tree' }).click();
	await page.getByTestId('file-tree-panel').getByRole('button', { name: 'README.md' }).click();
	await expect(page.getByTestId('file-viewer')).toBeVisible();
	await page.getByRole('button', { name: 'Split with chat' }).click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await page.getByRole('button', { name: 'Main chat' }).click();
	await expect(page.getByTestId('file-viewer')).toHaveCount(0);
	await expect(page.getByTestId('file-tab')).toHaveText(/README/);
});

test('@smoke adding a tracked folder selects it before launching', async ({ page }) => {
	const folderPick = '/home/alice/code/registered';
	await installMockBridge(page, {
		...fixtureFileTreeTwoSessions(),
		folderPick,
		chatPreview: { models: { codex: [] }, reply: 'Finished' },
	});
	await page.goto('/');
	await page.getByRole('button', { name: 'New chat', exact: true }).click();
	const dialog = page.getByRole('dialog');
	await dialog.getByText('Add folder').click();
	await expect(dialog.getByRole('button', { name: /registered/ })).toHaveAttribute(
		'aria-pressed',
		'true',
	);
	await dialog.getByRole('button', { name: 'Start chat' }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('textbox', { name: 'Message' }).fill('Inspect this folder');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Finished')).toBeVisible();
	const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
	expect(calls.filter((c) => c.name === 'add_project')).toHaveLength(1);
	expect(calls.find((c) => c.name === 'chat_send')?.args?.turn).not.toHaveProperty(
		'folderPath',
		folderPick,
	);
	expect(calls.some((c) => c.name === 'chat_save')).toBe(true);
});
