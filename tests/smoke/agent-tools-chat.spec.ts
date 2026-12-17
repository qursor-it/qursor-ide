import { test, expect } from '@playwright/test';
import { FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

test('@smoke chat tool commands stay local, respect project overrides and insert skills for review', async ({
	page,
}) => {
	const fixture = fixtureOneProjectOneSession();
	fixture.chatPreview = {
		models: { codex: [] },
		reply: 'Done',
		statuses: ['MCP · demo · connected · hello'],
		delayMs: 1800,
	};
	await installMockBridge(page, fixture);
	await page.addInitScript(() => localStorage.setItem('locus.mock.autonomy', 'null'));
	await page.addInitScript(
		(id) =>
			localStorage.setItem(
				'locus.mock.agentTools',
				JSON.stringify({
					servers: [
						{
							name: 'demo',
							transport: 'stdio',
							command: 'demo',
							providers: ['codex'],
							enabled: false,
						},
						{
							name: 'other',
							transport: 'stdio',
							command: 'other',
							providers: ['claude'],
							enabled: true,
						},
					],
					skills: [
						{
							name: 'check',
							description: 'Check tests',
							body: 'Inspect test coverage.',
							enabled: true,
						},
						{ name: 'hidden', description: 'Not available', body: 'Private', enabled: true },
					],
					projects: { [id]: { servers: { demo: true }, skills: { hidden: false } } },
				}),
			),
		FOO_ID,
	);
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const chat = page.getByTestId('unified-chat');
	const input = chat.getByRole('textbox', { name: 'Message' });
	const panel = page.getByRole('dialog', { name: 'MCP servers' });
	const demo = panel.getByRole('switch', { name: 'demo' });
	await page.getByRole('button', { name: 'Enable extended access' }).click();
	await input.fill('/plan');
	await input.press('Enter');
	await input.fill('/');
	await chat.getByRole('button', { name: '/mcp' }).click();
	await expect(demo).toBeDisabled();
	await expect(panel.getByText(/Project .*Requires Full Access/)).toBeVisible();
	await panel.getByRole('button', { name: 'Done' }).click();
	await input.fill('/au');
	await chat.getByRole('button', { name: '/auto', exact: true }).click();
	await input.fill(' /mcp ');
	await input.press('Enter');
	await expect(panel.getByRole('switch', { name: 'other' })).toBeDisabled();
	await expect(demo).toBeChecked();
	await panel.getByRole('button', { name: 'Done' }).click();
	await input.fill(`/skills ${'x'.repeat(63990)}`);
	await input.press('Enter');
	await page.getByRole('button', { name: 'Add check to draft' }).click();
	await expect(page.getByText(/Adding this skill would exceed/)).toBeVisible();
	await page.getByRole('dialog', { name: 'Skills' }).getByRole('button', { name: 'Done' }).click();
	await input.fill('/skills My task');
	await input.press('Enter');
	const search = page.getByRole('textbox', { name: 'Search skills' });
	const add = page.getByRole('button', { name: 'Add check to draft' });
	await expect(add).toBeVisible();
	await expect(page.getByText('hidden', { exact: true })).toHaveCount(0);
	await search.fill('missing');
	await expect(add).toHaveCount(0);
	await search.fill('tests');
	await add.click();
	await expect(input).toHaveValue(/My task[\s\S]+Inspect test coverage/);
	const calls = () =>
		page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? [])
				.filter((c) => c.name === 'chat_send' || c.name === 'chat_steer')
				.map((c) => c.args?.turn),
		);
	expect(await calls()).toHaveLength(0);
	await input.press('Enter');
	await input.fill('/mcp');
	await expect(chat.getByRole('button', { name: 'Steer' })).toBeDisabled();
	await input.press('Enter');
	await expect(chat.getByText('Done', { exact: true })).toBeVisible();
	expect(await calls()).toEqual([
		expect.objectContaining({
			enabledServers: [expect.objectContaining({ name: 'demo', command: 'demo' })],
		}),
	]);
	await chat.getByRole('button', { name: 'MCP · 1' }).click();
	await expect(panel.getByText('Last turn · connected · hello')).toBeVisible();
	await panel.getByRole('button', { name: 'Done' }).click();
	await page.evaluate(() => {
		const key = 'locus.mock.agentTools';
		localStorage.setItem(
			key,
			(localStorage.getItem(key) ?? '').replace('"command":"demo"', '"command":"changed"'),
		);
	});
	await chat.getByRole('button', { name: 'MCP · 1' }).click();
	await expect(panel.getByText(/changed/)).toBeVisible();
	await expect(demo).not.toBeChecked();
	await demo.click();
	await panel.getByRole('button', { name: 'Done' }).click();
	await input.fill('/plan');
	await input.press('Enter');
	await input.fill('/mcp');
	await input.press('Enter');
	await expect(demo).not.toBeChecked();
});

test('@smoke chat access can be declined, enabled and revoked globally', async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/?settings=agents');
	const control = page.getByRole('switch', { name: 'Extended chat access' });
	await expect(control).not.toBeChecked();
	await control.click();
	const prompt = page.getByRole('dialog', { name: 'Enable extended access for all chats?' });
	await prompt.getByRole('button', { name: 'Cancel' }).click();
	await expect(control).not.toBeChecked();
	await control.click();
	await prompt.getByRole('button', { name: 'Enable extended access' }).click();
	await expect(control).toBeChecked();
	await page.reload();
	await expect(control).toBeChecked();
	await control.click();
	await expect(control).not.toBeChecked();
	await page.reload();
	await expect(control).not.toBeChecked();
});
