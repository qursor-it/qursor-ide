import { expect, test } from '@playwright/test';
import { installMockBridge } from './fixtures';

test.describe('first run', () => {
	const claude = { installed: true, binaryPath: '/usr/bin/claude', version: '2.1.4' };

	test('@smoke the empty workspace offers compact folder and import actions', async ({ page }) => {
		await installMockBridge(page, { projects: [], sidebar: [], claudeCli: claude });
		await page.goto('/');

		const hero = page.getByTestId('first-run');
		await expect(hero.getByRole('heading', { name: 'Welcome to Locus' })).toBeVisible();
		const add = await page.getByTestId('empty-add-project').boundingBox();
		const imp = await page.getByTestId('empty-open-import').boundingBox();
		if (!add || !imp) throw new Error('Missing first-run actions');
		expect(add.height).toBeLessThanOrEqual(40);
		expect(imp.height).toBe(add.height);
		expect(imp.x).toBeGreaterThanOrEqual(add.x + add.width);

		await expect(
			page.getByTestId('sidebar-empty').getByRole('button', { name: 'Add folder' }),
		).toBeVisible();
		await expect(page.locator('aside').getByRole('button', { name: 'Add Project…' })).toHaveCount(
			0,
		);
		// An installed agent needs no pointer.
		await expect(page.getByTestId('first-run-no-agent')).toHaveCount(0);
	});

	test('@smoke Add folder in the empty sidebar registers the first project', async ({ page }) => {
		await installMockBridge(page, {
			projects: [],
			folderPick: '/home/alice/code/first',
		});
		await page.goto('/');
		await page.getByTestId('sidebar-empty').getByRole('button', { name: 'Add folder' }).click();
		await expect(page.getByTestId('sidebar').getByText('first', { exact: true })).toBeVisible();
		await expect(page.getByTestId('sidebar-empty')).toHaveCount(0);
	});

	test('@smoke Add Project opens the picker and lands on the new project', async ({ page }) => {
		await installMockBridge(page, {
			projects: [],
			sidebar: [],
			claudeCli: claude,
			folderPick: '/home/alice/code/brand-new',
		});
		await page.goto('/');
		await page.getByTestId('empty-add-project').click();
		await expect(page).toHaveURL(/projects\/[0-9a-f-]{36}$/);
		await expect(page.getByTestId('first-run')).toHaveCount(0);
	});

	test('@smoke Import from… offers every agent', async ({ page }) => {
		await installMockBridge(page, { projects: [], sidebar: [], claudeCli: claude });
		await page.goto('/');
		await page.getByTestId('empty-open-import').click();
		await expect(page.getByRole('menuitem', { name: /^Claude Code/ })).toBeVisible();
		await expect(page.getByRole('menuitem', { name: /^Codex/ })).toContainText('not installed');
		await page.getByRole('menuitem', { name: /^Codex/ }).click();
		await expect(
			page.getByTestId('import-projects').getByRole('heading', { name: 'Import from Codex' }),
		).toBeVisible();
	});

	test('@smoke the welcome mark loops unless motion is reduced', async ({ page }) => {
		await installMockBridge(page, { projects: [], sidebar: [], claudeCli: claude });
		await page.goto('/');
		const mark = page.getByTestId('workspace-logo').getByTestId('locus-mark');
		await expect(mark.locator('animate[repeatCount="indefinite"]')).toHaveCount(3);
		const dot = () =>
			mark.locator('circle').evaluate((el: SVGCircleElement) => el.cx.animVal.value);
		const outline = () =>
			mark.locator('path').evaluate((el: SVGPathElement) => el.getTotalLength());
		const x = await dot();
		const length = await outline();
		await expect.poll(dot).not.toBe(x);
		await expect.poll(outline).not.toBe(length);
		await page.getByTestId('mode-servers').click();
		await expect(mark).toBeVisible();
		await page.getByTestId('mode-sessions').click();
		await expect(mark).toBeVisible();
		const after = await dot();
		await expect.poll(dot).not.toBe(after);
		await page.emulateMedia({ reducedMotion: 'reduce' });
		await expect(mark.locator('animate')).toHaveCount(0);
		await expect(mark).toBeVisible();
	});

	test('@smoke with no agent found, the hero points at Settings → Agents', async ({ page }) => {
		await installMockBridge(page, { projects: [], sidebar: [] });
		await page.goto('/');
		const hint = page.getByTestId('first-run-no-agent');
		await expect(hint).toBeVisible();
		await hint.getByRole('button', { name: 'Settings → Agents' }).click();
		await expect(page).toHaveURL(/settings=agents/);
	});
});
