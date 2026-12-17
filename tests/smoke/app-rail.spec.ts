import { openProjectTool } from './fixtures';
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
	test('@smoke Projects can be collapsed and reopened', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await expect(page.getByTestId('sidebar')).toBeVisible();
		await page.getByTestId('sidebar-collapse').click();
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

		await openProjectTool(page, 'Git');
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
			['open-palette', 'open-settings', 'mode-sessions', 'sidebar-collapse'].map((id) =>
				page.getByTestId(id).boundingBox(),
			),
		);
	for (const width of [1100, 1440, 2553]) {
		await page.setViewportSize({ width, height: 900 });
		await expect(action).toHaveText('New chat');
		const primary = await action.boundingBox();
		expect(primary?.width).toBeLessThan(160);
		const before = await positions();
		const [search, settings, , projects] = before;
		if (!search || !settings || !projects) throw new Error('Missing header controls');
		expect(width - settings.x - settings.width).toBeLessThanOrEqual(16);
		expect(projects.y).toBeGreaterThanOrEqual(search.y + search.height);
		expect(projects.x).toBeLessThan(search.x);
		if (width >= 1440) expect(search.width).toBeGreaterThan(448);
		for (const [mode, label] of Object.entries({
			git: 'Open repository',
			canvas: 'New canvas',
			servers: 'Add server',
			sessions: 'New chat',
		})) {
			if (mode === 'git' || mode === 'canvas') {
				await openProjects(page);
				await openProjectTool(page, mode === 'git' ? 'Git' : 'Canvas');
				await expect(page.getByTestId('mode-sessions')).toHaveAttribute('aria-selected', 'true');
			} else {
				await page.getByTestId(`mode-${mode}`).click();
				await expect(page.getByTestId(`mode-${mode}`)).toHaveAttribute('aria-selected', 'true');
			}
			await expect(action).toHaveText(label);
			expect(await action.boundingBox()).toEqual(primary);
			expect(await action.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
			const after = await positions();
			expect(after).toEqual(before);
		}
		await page.getByTestId('sidebar-collapse').click();
		expect(await positions()).toEqual(before);
	}
});

test('@smoke empty workspaces center the Locus logo and guidance', async ({ page }) => {
	await installMockBridge(page, { projects: [] });
	await page.goto('/');
	const hero = page.getByTestId('first-run');
	await expect(hero).toBeVisible();

	for (const mode of ['sessions', 'servers']) {
		if (mode !== 'sessions') await page.getByTestId('mode-' + mode).click();
		const workspace =
			mode === 'sessions' ? hero : page.getByTestId('mode-empty').filter({ visible: true });
		await expect(page.getByTestId('workspace-logo').getByTestId('locus-mark')).toHaveCSS(
			'width',
			'112px',
		);
		const message = page.getByTestId('sidebar-empty').filter({ visible: true });
		await expect(message).toBeVisible();
		expect(
			await message.evaluate((el) => {
				const parent = el.parentElement!.getBoundingClientRect();
				const rect = el.getBoundingClientRect();
				return Math.abs(rect.y + rect.height / 2 - parent.y - parent.height / 2);
			}),
		).toBeLessThan(5);
		const offset = await workspace.evaluate((el) => {
			const card = el.getBoundingClientRect();
			const logo = document
				.querySelector('[data-testid="workspace-logo"] svg')!
				.getBoundingClientRect();
			return Math.max(
				Math.abs(logo.x + logo.width / 2 - card.x - card.width / 2),
				Math.abs(logo.bottom - card.y - card.height / 2),
			);
		});
		expect(offset).toBeLessThan(1);
	}
});
