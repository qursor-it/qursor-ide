import { expect, test } from '@playwright/test';
import {
	openProjects,
	chooseProject,
	fixtureOneProjectOneSession,
	installMockBridge,
} from './fixtures';

/**
 * The header's update badge (specs/05-features.md F14).
 *
 * The updater itself is a Tauri plugin and inert in the browser, so the fixture
 * drives the `ready` state. What's under test is the part that can actually go
 * wrong: whether a restart can kill a live agent session without asking,
 * working or not (ADR-0020).
 */
test.describe('update badge', () => {
	test('@smoke offers a manual check when nothing is staged', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await openProjects(page);

		// The restart badge is absent, but the footer still says what the updater
		// is for — and clicking it checks now rather than waiting for the poll.
		await expect(page.getByTestId('update-badge')).toHaveCount(0);
		const check = page.getByTestId('update-check');
		await expect(check).toHaveText('Check for updates');

		await check.click();
		await expect(check).toHaveText('Up to date');
		// …and it settles back rather than leaving a stale acknowledgement.
		await expect(check).toHaveText('Check for updates', { timeout: 6000 });
	});

	test('@smoke a check you asked for says why it failed', async ({ page }) => {
		// ADR-0065: the one toast the updater raises for a lookup is for a check
		// somebody is waiting on. The launch check fails the same way here and
		// must stay quiet — offline is not news every six hours.
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			updateFails: { message: 'Process: update check: error sending request' },
		});
		await page.goto('/');
		await openProjects(page);
		const check = page.getByTestId('update-check');
		await expect(check).toHaveText('Check for updates');
		await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);

		await check.click();
		const toast = page.locator('[data-sonner-toast]');
		await expect(toast).toHaveCount(1);
		await expect(toast).toContainText('Could not check for updates');
		await expect(toast).toContainText('error sending request');
		// A second failed check replaces it rather than stacking a copy.
		await check.click();
		await expect(toast).toHaveCount(1);
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('projects-dialog')).toBeHidden();
		// And it closes: sonner positions its close button off the card when
		// unstyled, so a visible, clickable one is the primitive's own fix (ADR-0065).
		await toast.getByRole('button', { name: 'Close toast' }).click();
		await expect(toast).toHaveCount(0);
	});

	test('@smoke an update that was found and could not install says so unasked', async ({
		page,
	}) => {
		// The 2026-09-25 alpha pointer: the launch check found the update, the
		// download 404'd, and nothing on screen changed.
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			updateFails: { message: 'Process: download failed: 404', version: '0.50.0-alpha.2' },
		});
		await page.goto('/');
		await openProjects(page);
		const toast = page.locator('[data-sonner-toast]');
		await expect(toast).toContainText('Could not install 0.50.0-alpha.2');
		await expect(toast).toContainText('404');
	});

	test('@smoke shows the staged version and restarts when nothing is running', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await openProjects(page);

		const badge = page.getByTestId('update-badge');
		// **The label says `Update ready`; the version is in the tooltip.** F14 has
		// said so since 2026-08-17 and the code said `v0.2.0 ready · Restart` until
		// 2026-08-18 — a label whose min-content width the footer does not have.
		await expect(badge).toHaveText('Update ready');
		await expect(badge).toHaveAttribute('title', /Version 0\.2\.0/);
		await badge.click();

		// No live PTY, so no dialog — straight to relaunch.
		await expect(page.getByText('Restart to update?')).toHaveCount(0);
		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(true);
	});

	test('@smoke confirms before interrupting a working session', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');

		// Open a session so a terminal is live — relaunch() would kill it, and
		// unlike a window close it never reaches the quit guard (ADR-0005).
		await chooseProject(page, 'foo');
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await page.getByTestId('sidebar-collapse').click();

		await page.getByTestId('update-badge').click();

		await expect(page.getByText('Restart to update?')).toBeVisible();
		// Spawn leaves the session `working`: its turn is what the update interrupts.
		await expect(
			page.getByText(
				'Locus 0.2.0 is ready. Claude sessions pause and resume when you return to their tab; shells and other agents stop. 1 session is working and will be interrupted.',
			),
		).toBeVisible();
		// Nothing happened yet.
		let calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(false);

		await page.getByRole('button', { name: 'Update now' }).click();
		calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(true);
	});

	test('@smoke asks even when the session is only waiting', async ({ page }) => {
		// Updating suspends or stops every session, so an idle one is asked about too: gated on
		// "working", the restart killed it without a word.
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await chooseProject(page, 'foo');
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await page.getByTestId('sidebar-collapse').click();

		// Spawn leaves a session `working`; this is Claude handing the turn back.
		await page.evaluate(() => {
			window.__LOCUS_EMIT__?.('terminal:status', {
				id: 'mock-terminal-id',
				status: 'waiting_input',
				lastActivity: Date.now(),
			});
		});
		await expect(page.locator('main header [title="Waiting for input"]')).toHaveCount(1);

		await page.getByTestId('update-badge').click();

		await expect(page.getByText('Restart to update?')).toBeVisible();
		// Nothing is working, so nothing is said to be interrupted.
		await expect(
			page.getByText(
				'Locus 0.2.0 is ready. Claude sessions pause and resume when you return to their tab; shells and other agents stop.',
				{ exact: true },
			),
		).toBeVisible();
		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(false);
	});

	test('@smoke the badge degrades instead of pushing the zoom controls out', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();

		const badge = page.getByTestId('update-badge');
		const zoom = page.getByRole('button', { name: 'Zoom in' });
		await expect(badge).toBeVisible();

		// Squeeze the sidebar to its 180px floor through the same keyboard path the
		// resize test uses, then zoom to 120% — the two together are the reported
		// case, where the badge ran under the zoom controls and was clipped
		// mid-word.
		const separator = page.getByRole('separator', { name: 'Resize sidebar' });
		await separator.focus();
		for (let i = 0; i < 30; i++) await separator.press('ArrowLeft');
		await page.getByRole('button', { name: 'Zoom in' }).click();
		await page.getByRole('button', { name: 'Zoom in' }).click();

		const sidebar = await page.getByTestId('sidebar').boundingBox();
		const badgeBox = await badge.boundingBox();
		const zoomBox = await zoom.boundingBox();
		if (!sidebar || !badgeBox || !zoomBox) throw new Error('footer not laid out');

		// Nothing leaves the sidebar, and the badge stops before the controls it
		// used to run under. A clipped badge still reports a bounding box, so the
		// assertion that catches the bug is this one: its right edge against its
		// neighbour's left.
		expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(zoomBox.x + 1);
		expect(zoomBox.x + zoomBox.width).toBeLessThanOrEqual(sidebar.x + sidebar.width + 1);
		// And the control it used to displace is still fully inside the sidebar.
		expect(zoomBox.width).toBeGreaterThan(0);
	});

	test('@smoke the badge does not change the footer height', async ({ page }) => {
		// The footer used to hug its content, and the badge is 24px against an 18px
		// row — so staging an update grew the footer by 6px and shifted the whole
		// sidebar to say something the badge was already saying (F14).
		const footer = page.getByTestId('sidebar-footer');

		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await expect(page.getByTestId('update-check')).toBeVisible();
		const atRest = await footer.boundingBox();

		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.reload();
		await page.getByTestId('mode-servers').click();
		await expect(page.getByTestId('update-badge')).toBeVisible();
		const staged = await footer.boundingBox();

		if (!atRest || !staged) throw new Error('footer not laid out');
		expect(staged.height).toBe(atRest.height);
	});

	test('@smoke Later dismisses without restarting', async ({ page }) => {
		await installMockBridge(page, { ...fixtureOneProjectOneSession(), updateReady: '0.2.0' });
		await page.goto('/');
		await chooseProject(page, 'foo');
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await page.getByTestId('sidebar-collapse').click();

		await page.getByTestId('update-badge').click();
		await page.getByRole('button', { name: /later/i }).click();

		await expect(page.getByText('Restart to update?')).toHaveCount(0);
		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.some((c) => c.name === 'relaunch')).toBe(false);
		// The badge is still there — the update is staged, just not applied.
		await expect(page.getByTestId('update-badge')).toBeVisible();
	});
});
