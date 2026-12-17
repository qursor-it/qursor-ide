import { test, expect } from '@playwright/test';
import {
	fixtureSessionInAWorktree,
	fixtureOneProjectOneSession,
	saveAndCloseSettings,
	installMockBridge,
	FOO_ID,
} from './fixtures';

test('@smoke project opens chat directly, keeps approvals through tab changes and deletes saved history', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	await installMockBridge(page, {
		...fixture,
		chatPreview: {
			models: { codex: [] },
			reply: 'Applied',
			approval: { title: 'Change requested', detail: 'Update README.md' },
		},
	});
	await page.goto(`/#/projects/${FOO_ID}`);
	await expect(page.getByRole('button', { name: 'New chat', exact: true })).toHaveCount(1);
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'project-overview.png' });
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	await expect(page).toHaveURL(/\/chats\//);
	const chat = page.getByTestId('unified-chat');
	await expect(chat.getByTestId('chat-mode')).toHaveCount(0);
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Revise the readme');
	const send = chat.getByRole('button', { name: 'Send', exact: true });
	await send.click();
	await expect(chat.getByTestId('chat-approval')).toContainText('README.md');
	const url = page.url();
	await expect(page.getByTestId('session-tabs')).toContainText('Revise the readme');
	await page.getByTestId('mode-action').getByRole('button', { name: 'New chat' }).click();
	const tabs = page.getByTestId('session-tabs').getByRole('tab');
	await expect(tabs).toHaveCount(2);
	await expect(chat.getByTestId('chat-approval')).toHaveCount(0);
	await tabs.first().click();
	await chat.getByTestId('chat-deny').click();
	await expect(input).toHaveValue('Revise the readme');
	await send.click();
	await chat.getByTestId('chat-allow').click();
	await expect(chat.getByText('Applied')).toBeVisible();
	await page.reload();
	await expect(chat.getByText('Applied')).toBeVisible();
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.keyboard.press('Control+k');
	await page.getByTestId('command-palette').getByRole('combobox').fill('REVISE');
	await page
		.locator('[data-testid^="palette-item-chat:"]')
		.filter({ hasText: 'Revise the readme' })
		.click();
	await expect(page).toHaveURL(url);
	await page.goto('/#/search?q=REVISE');
	await page
		.getByRole('region', { name: 'Chats' })
		.getByRole('link', { name: /Revise the readme/ })
		.click();
	await expect(page).toHaveURL(url);
	await expect(chat.getByText('Applied')).toBeVisible();
	await page.goto(`/#/projects/${FOO_ID}`);
	const main = page.getByRole('main');
	await main.getByRole('button', { name: 'Delete chat Revise the readme' }).click();
	await page.getByRole('dialog').getByRole('button', { name: 'Delete chat' }).click();
	await expect(main.getByText('Revise the readme')).toHaveCount(0);
	await page.reload();
	await expect(main.getByRole('button', { name: 'New chat', exact: true })).toBeVisible();
	await expect(main.getByText('Revise the readme')).toHaveCount(0);
	const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
	expect(calls.some((c) => c.name === 'terminal_spawn')).toBe(false);
});

test('@smoke delegate uses the configured provider and selected checkout', async ({ page }) => {
	const fixture = fixtureSessionInAWorktree();
	fixture.chatPreview = {
		models: { codex: [], claude: [{ id: 'sonnet', name: 'Sonnet', efforts: [] }] },
		reply: 'Finished',
	};
	await installMockBridge(page, fixture);
	await page.goto('/?settings=agents');
	await page.getByRole('combobox', { name: 'Subagent', exact: true }).click();
	await page.getByRole('option', { name: 'Claude Code', exact: true }).click();
	await saveAndCloseSettings(page);
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	await page.getByRole('button', { name: 'Delegate', exact: true }).click();
	await expect(chat.getByRole('combobox', { name: 'Agent' })).toContainText('Claude Code');
	const checkout = chat.getByRole('combobox', { name: 'Working directory' });
	await checkout.click();
	await page.getByRole('option', { name: /feature-x/ }).click();
	await chat.getByRole('textbox', { name: 'Message' }).fill('Inspect checkout');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('Finished')).toBeVisible();
	const turn = await page.evaluate(
		() => window.__LOCUS_TEST_CALLS__?.find((c) => c.name === 'chat_send')?.args?.turn,
	);
	expect(turn).toMatchObject({
		selection: { provider: 'claude' },
		folderPath: '/home/alice/code/worktrees/feature-x',
	});
	await page.reload();
	await page.getByRole('button', { name: /Agent 1.*Claude Code/ }).click();
	await expect(checkout).toContainText('feature-x');
});

test('@smoke Auto starts each chat, Plan survives provider switches and catalogs only reload on demand', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: {
			codex: [],
			claude: [
				{ id: 'opus', name: 'Opus 5.5', efforts: ['high'] },
				{ id: 'claude-opus-4-8', name: 'Opus 4.8', efforts: [] },
			],
		},
		reply: 'A plan',
	};
	await installMockBridge(page, fixture);
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const mode = chat.getByTestId('chat-plan');
	await expect(mode).toHaveCount(0);
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('/plan Review the patch');
	await input.press('Enter');
	await expect(input).toHaveValue('Review the patch');
	for (const name of ['Claude Code', 'Codex', 'Claude Code']) {
		await chat.getByRole('combobox', { name: 'Agent' }).click();
		await page.getByRole('option', { name, exact: true }).click();
		await expect(mode).toHaveText('Plan');
	}
	await chat.getByRole('combobox', { name: 'Model' }).click();
	await page.getByRole('option', { name: 'Opus 4.8' }).click();
	await chat.getByRole('textbox', { name: 'Message' }).fill('Explain the changes');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await expect(chat.getByText('A plan')).toBeVisible();
	const calls = () =>
		page.evaluate(() =>
			window.__LOCUS_TEST_CALLS__
				?.filter((c) => c.name === 'chat_models')
				.map((c) => c.args?.provider),
		);
	expect((await calls())?.sort()).toEqual(['antigravity', 'claude', 'codex', 'opencode']);
	expect(
		await page.evaluate(
			() => window.__LOCUS_TEST_CALLS__?.find((c) => c.name === 'chat_send')?.args?.turn,
		),
	).toMatchObject({ mode: 'plan', selection: { model: 'claude-opus-4-8' } });
	await page.keyboard.press('Control+,');
	await page.getByTestId('settings-nav-agents').click();
	await page.getByRole('button', { name: 'Refresh providers and models' }).click();
	await expect.poll(calls).toHaveLength(8);
});

test('@smoke team routing saves preferences and limits planner suggestions before dispatch', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [{ id: 'sample', name: 'Sample', efforts: ['low', 'medium', 'high'] }] },
		reply: '@codex(sample, high) Review changes',
	};
	await installMockBridge(page, fixture);
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	await page.keyboard.press('Control+,');
	await page.getByTestId('settings-nav-agents').click();
	await page.getByLabel('Smart routing', { exact: true }).click();
	for (const [field, value] of [
		['model', 'Sample'],
		['reasoning', 'low'],
		['maximum', 'medium'],
	]) {
		await page.getByLabel(`Codex ${field}`, { exact: true }).click();
		await page.getByRole('option', { name: value, exact: true }).click();
	}
	if (process.env.CHAT_CAPTURE) await page.screenshot({ path: 'unified-chat-routing.png' });
	await saveAndCloseSettings(page);
	const input = page.getByTestId('unified-chat').getByRole('textbox', { name: 'Message' });
	await input.fill('@codex Read files');
	await input.press('Enter');
	await expect(page.getByLabel('Task reasoning')).toHaveText('low');
	await page.getByRole('button', { name: 'Cancel', exact: true }).click();
	await input.fill('/team Review');
	await input.press('Enter');
	await expect(page.getByLabel('Task reasoning')).toHaveText('medium');
	await page.getByRole('button', { name: 'Run team' }).click();
	await expect
		.poll(() =>
			page.evaluate(() =>
				window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'chat_send').map((c) => c.args?.turn),
			),
		)
		.toMatchObject([
			{ mode: 'plan', text: expect.stringContaining('sample') },
			{ selection: { provider: 'codex', model: 'sample', effort: 'medium' } },
		]);
});
