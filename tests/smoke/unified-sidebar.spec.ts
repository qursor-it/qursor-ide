import { openProjectTool } from './fixtures';
/**
 * The frame every mode shares: a full-width top bar with the sidebar below
 * it, the Sessions body inside it kept mounted across modes.
 */
import { expect, test } from '@playwright/test';
import {
	openProjects,
	chooseProject,
	FOO_ID,
	fixtureOneProjectOneSession,
	installMockBridge,
} from './fixtures';

async function openSession(page: import('@playwright/test').Page) {
	await chooseProject(page, 'foo');
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
}

test.describe('unified sidebar', () => {
	test('@smoke Projects keeps its column on home, project or session routes', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		const check = async () => {
			await expect(page.getByTestId('sidebar')).toBeVisible();
			await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toBeVisible();
		};
		await check();
		await chooseProject(page, 'foo');
		await check();
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await check();
		await page.getByTestId('sidebar-collapse').click();
		await expect(page.getByTestId('sidebar')).toHaveCount(0);
		await openProjects(page);
		await check();
		await expect(page.getByTestId('sidebar-collapse')).toBeFocused();
		await expect(page.locator('header').first().getByText('Locus')).toBeVisible();
	});
	test('@smoke a shell survives a mode round trip', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openSession(page);
		await page.getByTestId('shell-footer').getByRole('button', { name: 'Terminal' }).click();
		await expect(page.getByTestId('shell-pane-host')).toHaveCount(1);

		await openProjectTool(page, 'Git');
		await page.getByTestId('mode-sessions').click();

		await expect(page.getByTestId('shell-pane-host')).toHaveCount(1);
		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.filter((c) => c.name === 'shell_spawn')).toHaveLength(1);
	});

	test('@smoke filtering Projects stays on the session without changing it', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openSession(page);
		const url = page.url();
		await openProjects(page);
		await page.getByPlaceholder('Filter projects…').fill('foo');
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('sidebar')).toBeVisible();
		expect(page.url()).toBe(url);
	});
	test('@smoke at 1100px with a 480px sidebar the search and tabs are on screen', async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1100, height: 800 });
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openSession(page);
		await openProjectTool(page, 'Git');
		const handle = (await page.getByRole('separator', { name: 'Resize sidebar' }).boundingBox())!;
		const y = handle.y + handle.height / 2;
		await page.mouse.move(handle.x + handle.width / 2, y);
		await page.mouse.down();
		await page.mouse.move(handle.x + 900, y, { steps: 5 });
		await page.mouse.up();
		expect((await page.getByTestId('sidebar').boundingBox())!.width).toBe(480);

		const bar = page.getByTestId('git-mode-view').getByTestId('git-action-bar');
		await expect(bar).toBeVisible();
		expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		for (const id of ['open-palette', 'session-tabs']) {
			const box = (await page.getByTestId(id).first().boundingBox())!;
			expect(box.x + box.width).toBeLessThanOrEqual(1100);
		}
	});

	test('@smoke the file tree can still widen at 1100px with the default sidebar', async ({
		page,
	}) => {
		// At 480px the ceiling is under the panel's floor by arithmetic; the default
		// width is where a stale sidebar term in the ceiling would show.
		await page.setViewportSize({ width: 1100, height: 800 });
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openSession(page);

		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		const panel = page.getByTestId('file-tree-panel');
		await expect(panel).toBeVisible();
		const before = (await panel.boundingBox())!.width;
		const handle = page.getByRole('separator', { name: 'Resize file tree' });
		await handle.focus();
		await handle.press('ArrowLeft');
		await handle.press('ArrowLeft');
		expect((await panel.boundingBox())!.width).toBeGreaterThan(before);
	});

	test('@smoke focus follows the toggle in both directions', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');

		await openProjectTool(page, 'Git');
		await page.getByTestId('sidebar-collapse').click();
		await expect(page.getByTestId('sidebar-collapse')).toBeFocused();

		await page.getByTestId('sidebar-collapse').click();
		await expect(page.getByTestId('sidebar-collapse')).toBeFocused();
	});

	test('@smoke canvas lists its canvases beside Projects', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openProjectTool(page, 'Canvas');

		await expect(page.getByTestId('canvas-sidebar')).toBeVisible();
		await expect(page.getByRole('separator', { name: 'Resize sidebar' })).toHaveCount(1);
	});

	test("@smoke git's tree is beside Projects", async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto(`/#/projects/${FOO_ID}`);
		await openProjectTool(page, 'Git');

		await expect(page.getByTestId('git-sidebar')).toBeVisible();
	});

	test('@smoke collapse in Git mode, expand from the top bar', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto(`/#/projects/${FOO_ID}`);
		await openProjectTool(page, 'Git');
		await expect(page.getByTestId('git-sidebar')).toBeVisible();

		await page.getByTestId('sidebar-collapse').click();
		await expect(page.getByTestId('sidebar')).toHaveCount(0);
		await expect(page.getByTestId('git-sidebar')).toBeVisible();
		await page.getByTestId('sidebar-collapse').click();

		await expect(page.getByTestId('git-sidebar')).toBeVisible();
		await expect(page.getByTestId('git-mode-view')).toBeVisible();
	});

	test('@smoke servers: the book and the vault are beside Projects', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openProjectTool(page, 'Git');
		const gitWidth = (await page.getByTestId('sidebar').boundingBox())!.width;
		await page.getByTestId('mode-servers').click();

		const sidebar = page.getByTestId('sidebar');
		await expect(sidebar.getByTestId('server-book')).toBeVisible();
		await expect(sidebar.getByTestId('sidebar-footer').getByTestId('vault-state')).toBeVisible();
		expect((await sidebar.boundingBox())!.width).toBe(gitWidth);
	});

	test('@smoke Projects exposes zoom without replacing the shell footer', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openSession(page);
		await openProjects(page);
		await expect(page.getByTestId('sidebar-footer')).toBeVisible();
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('shell-footer')).toBeVisible();
	});
	test('@smoke a collapsed sidebar expands on the icon of the mode you are in only', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openProjectTool(page, 'Git');
		await page.getByTestId('sidebar-collapse').click();
		await expect(page.getByTestId('sidebar')).toHaveCount(0);

		await page.getByTestId('mode-servers').click();
		await expect(page.getByTestId('sidebar')).toHaveCount(0);
		await page.getByTestId('mode-servers').click();
		await expect(page.getByTestId('sidebar')).toBeVisible();
	});
});

test('@smoke project tools share the chat strip and reopen without duplicates', async ({
	page,
}) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto(`/#/projects/${FOO_ID}`);
	await page.getByRole('main').getByRole('button', { name: 'New chat', exact: true }).click();
	const input = page.getByRole('textbox', { name: 'Message' });
	await input.fill('Draft for review');
	await openProjectTool(page, 'Git');
	await openProjectTool(page, 'Git');
	const strip = page.getByTestId('session-tabs');
	await expect(strip.getByTestId('git-tab')).toHaveCount(1);
	await openProjectTool(page, 'Canvas');
	await expect(strip.getByRole('tab')).toHaveCount(3);
	await expect(page.getByTestId('sidebar')).toBeVisible();
	await expect(page.getByTestId('mode-git')).toHaveCount(0);
	await expect(page.getByTestId('mode-canvas')).toHaveCount(0);
	await page.keyboard.press('Control+PageUp');
	await expect(page.getByTestId('git-mode-view')).toBeVisible();
	await strip.getByRole('tab').first().click();
	await expect(input).toHaveValue('Draft for review');
	await strip.getByTestId('canvas-tab').click();
	await expect(page.getByTestId('canvas-sidebar')).toBeVisible();
	await page.keyboard.press('Control+w');
	await expect(strip.getByTestId('canvas-tab')).toHaveCount(0);
	await expect(input).toHaveValue('Draft for review');
});
