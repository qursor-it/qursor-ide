import { test, expect } from '@playwright/test';
import {
	openProjects,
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
	await expect(page.getByTestId('session-tabs').getByTitle('Waiting for input')).toBeVisible();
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
	await page.goto('/#/search?q=APPLIED');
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

test('@smoke chat dots follow background replies in tabs, sidebar and project avatar', async ({
	page,
}) => {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		chatPreview: { models: { codex: [] }, reply: 'Ready', delayMs: 3200 },
	});
	await page.goto('/#/projects/' + FOO_ID);
	await openProjects(page);
	const project = page.getByTestId('project-row-' + FOO_ID);
	const expand = project.getByRole('button', { name: 'Expand foo', exact: true });
	if (await expand.isVisible()) await expand.click();
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	await input.fill('Audit the project');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	const tab = page.getByTestId('session-tabs').getByRole('tab').first();
	const row = page
		.getByTestId('sidebar')
		.getByRole('button', { name: 'Audit the project', exact: true });
	await expect(tab.getByTitle('Working')).toBeVisible();
	await expect(row.getByTitle('Working')).toBeVisible();
	await expect(project.getByTitle('Working')).toBeVisible();
	await page.getByTestId('mode-action').getByRole('button', { name: 'New chat' }).click();
	for (const target of [tab, row, project])
		await expect(target.locator('[data-unseen]')).toBeVisible({ timeout: 10000 });
	await expect(page.getByTestId('mode-sessions-count')).toHaveText('1');
	await page.keyboard.press('Control+k');
	await expect(
		page.locator('[data-testid^="palette-item-chat:"]').filter({ hasText: 'Audit the project' }),
	).toBeVisible();
	await expect(page.getByTestId('palette-item-a:next')).toBeVisible();
	await page.keyboard.press('Escape');
	await page.getByTestId('tab-group-chip').first().click();
	await expect(page.getByTestId('tab-group-chip').first().locator('[data-unseen]')).toBeVisible();
	await page.getByTestId('tab-group-chip').first().click();
	if (process.env.DOT_CAPTURE)
		await page.getByTestId('sidebar').screenshot({ path: process.env.DOT_CAPTURE });
	await tab.click();
	await expect(chat.getByText('Ready', { exact: true })).toBeVisible();
	for (const target of [tab, row, project])
		await expect(target.locator('[data-unseen]')).toHaveCount(0);
	await expect(tab.getByTitle('Stopped')).toBeVisible();
	await expect(page.getByTestId('mode-sessions-count')).toHaveCount(0);
});

test('@smoke unfocused chat notifies once without sharing message content', async ({ page }) => {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		chatPreview: { models: { codex: [] }, reply: 'Private answer', delayMs: 1000 },
	});
	await page.goto('/#/projects/' + FOO_ID);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const input = page.getByTestId('unified-chat').getByRole('textbox', { name: 'Message' });
	await input.fill('Private prompt');
	await page.evaluate(() => window.__LOCUS_EMIT__?.('tauri://blur', null));
	await input.press('Enter');
	const notices = () =>
		page.evaluate(() => window.__LOCUS_TEST_CALLS__?.filter((c) => c.name === 'attention_show'));
	await expect.poll(notices).toHaveLength(1);
	expect(JSON.stringify(await notices())).not.toContain('Private');
	await page.evaluate(() => window.__LOCUS_EMIT__?.('tauri://focus', null));
	await expect(page.getByTestId('session-tabs').locator('[data-unseen]')).toHaveCount(0);
});

test('@smoke update asks before interrupting a chat without terminals', async ({ page }) => {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		updateReady: '0.2.0',
		chatPreview: { models: { codex: [] }, reply: 'Ready', delayMs: 15000 },
	});
	await page.goto('/#/projects/' + FOO_ID);
	await openProjects(page);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	await chat.getByRole('textbox', { name: 'Message' }).fill('Work');
	await chat.getByRole('button', { name: 'Send', exact: true }).click();
	await page.getByTestId('update-badge').click();
	await expect(page.getByRole('dialog')).toContainText(
		'Updating stops all active Unified Chat requests.',
	);
	await page.getByText('Later', { exact: true }).click();
	expect(
		await page.evaluate(() => window.__LOCUS_TEST_CALLS__?.some((c) => c.name === 'relaunch')),
	).toBe(false);
});
