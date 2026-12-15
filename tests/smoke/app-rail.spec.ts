/**
 * ADR-0093, ADR-0100 — the app rail: the two modes on the left edge, always
 * drawn, and the project tree beside it.
 */
import { expect, test } from '@playwright/test';
import {
	openProjects,
	chooseProject,
	FOO_ID,
	fixtureOneProjectOneSession,
	installMockBridge,
} from './fixtures';

test.describe('app rail', () => {
	test('@smoke Projects is temporary and stays closed on reload', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.getByTestId('projects-dialog')).toHaveCount(0);
		await openProjects(page);
		await expect(page.getByTestId('sidebar')).toHaveCount(0);
		await expect(page.getByTestId('app-rail')).toBeVisible();

		await page.reload();
		await expect(page.getByTestId('sidebar')).toHaveCount(0);

		await openProjects(page);
		await expect(page.getByTestId('projects')).toBeVisible();
	});

	test('@smoke has no Inbox, Board or project tiles, and stays in Git mode', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto(`/#/projects/${FOO_ID}`);
		await expect(page.getByTestId('app-rail').getByRole('button', { name: 'foo' })).toHaveCount(0);
		await expect(page.getByTestId('inbox')).toHaveCount(0);
		await expect(page.getByTestId('open-board')).toHaveCount(0);

		await page.getByRole('tab', { name: 'Git' }).click();
		await expect(page.getByTestId('app-rail')).toBeVisible();
		await page.getByRole('tab', { name: 'Sessions' }).click();
		await expect(page.getByTestId('git-mode-view')).toHaveCount(0);
	});

	test('@smoke the Sessions badge counts the sessions that need you', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await chooseProject(page, 'foo');
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await expect(page.getByTestId('mode-sessions-count')).toHaveCount(0);

		await page.evaluate(() =>
			window.__LOCUS_EMIT__?.('terminal:status', {
				id: 'mock-terminal-id',
				status: 'waiting_input',
				lastActivity: Date.now(),
			}),
		);
		await expect(page.getByTestId('mode-sessions-count')).toHaveText('1');
	});
});

test('@smoke header controls and the tab origin stay fixed across modes', async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	const action = page.getByTestId('mode-action').getByRole('button');
	const positions = () =>
		Promise.all(
			['open-palette', 'open-settings', 'mode-git', 'sidebar-collapse'].map((id) =>
				page.getByTestId(id).boundingBox(),
			),
		);
	for (const width of [1100, 1440, 2553]) {
		await page.setViewportSize({ width, height: 900 });
		await expect(action).toHaveText('New chat');
		const primary = await action.boundingBox();
		const plus = await action.locator('svg').boundingBox();
		const before = await positions();
		const [search, settings, , projects] = before;
		if (!search || !settings || !projects) throw new Error('Missing header controls');
		expect(width - settings.x - settings.width).toBeLessThanOrEqual(16);
		expect(projects.y).toBeGreaterThanOrEqual(search.y + search.height);
		expect(projects.x).toBeLessThan(search.x);
		for (const [mode, label] of Object.entries({
			git: 'Open repository',
			canvas: 'New canvas',
			servers: 'Add server',
			sessions: 'New chat',
		})) {
			await page.getByTestId(`mode-${mode}`).click();
			await expect(page.getByTestId(`mode-${mode}`)).toHaveAttribute('aria-selected', 'true');
			await expect(action).toHaveText(label);
			expect(await action.boundingBox()).toEqual(primary);
			expect(await action.locator('svg').boundingBox()).toEqual(plus);
			const after = await positions();
			expect(after).toEqual(before);
		}
		await openProjects(page);
		await page.keyboard.press('Escape');
		await page.getByTestId('projects-dialog').waitFor({ state: 'hidden' });
		expect(await positions()).toEqual(before);
	}
});
