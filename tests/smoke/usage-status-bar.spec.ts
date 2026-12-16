/**
 * Usage monitor — the status bar along the window's bottom edge.
 *
 * Rust owns the readings (`get_usage`, `usage:changed`, `session_usage`);
 * these tests own what the renderer draws from them: one group per installed
 * agent with its default profile, a fill that is neutral until a threshold,
 * the popover listing every profile, and the pref that hides the bar.
 */
import { expect, test } from '@playwright/test';
import { FOO_ID, fixtureWithUsage, installMockBridge } from './fixtures';

test.describe('usage status bar', () => {
	test('@smoke usage status bar shows limits, colours the one past 90%, opens the detail', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureWithUsage());
		await page.goto(`/#/projects/${FOO_ID}/sessions/session-uuid-001`);

		const bar = page.getByTestId('status-bar');
		await expect(bar).toBeVisible();
		await expect(page.getByTestId('usage-group-claude')).toContainText('62%');
		await expect(page.getByTestId('usage-group-claude')).toContainText('31%');
		await expect(page.getByTestId('usage-group-codex')).toContainText('92%');

		// Both windows of a provider count down to their reset. The fixture sets
		// the resets relative to now (2h and 80h), so the figure is a regex:
		// the clock has moved a little by the time it renders.
		await expect(page.getByTestId('usage-reset-claude-5h')).toHaveText(/^· (1h \d+m|2h 0m)$/);
		await expect(page.getByTestId('usage-reset-claude-wk')).toHaveText(/^· 3d [78]h$/);
		await expect(page.getByTestId('usage-reset-codex-5h')).toHaveText(/^· (\d+m|1h 0m)$/);
		await expect(page.getByTestId('usage-reset-codex-wk')).toHaveText(/^· (4d 23h|5d 0h)$/);
		// The exact moment is the hover title.
		await expect(page.getByTestId('usage-reset-claude-5h')).toHaveAttribute('title', /^resets at /);

		// Neutral below 70, red from 90.
		await expect(page.getByTestId('usage-fill-claude-5h')).toHaveClass(/bg-muted-foreground/);
		await expect(page.getByTestId('usage-fill-codex-5h')).toHaveClass(/bg-destructive/);

		// The session in front, on the right.
		await expect(page.getByTestId('status-bar-session')).toHaveText('1.8M tok · ~$4.12');

		await bar.click({ button: 'right' });
		await expect(page.getByTestId('usage-popover').getByRole('status')).toHaveText(
			'Refresh requested',
		);
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('usage-popover')).toHaveCount(0);
		await bar.click();
		const popover = page.getByTestId('usage-popover');
		await expect(popover).toBeVisible();
		await popover.getByRole('button', { name: 'Refresh' }).click();
		await expect(popover.getByRole('status')).toHaveText('Refresh requested');
		await expect(popover.getByText('Weekly').first()).toBeVisible();
		// Every profile, not only the default the bar shows.
		await expect(popover.getByText('Work')).toBeVisible();
		await expect(popover.getByText('This session')).toBeVisible();
	});

	test('@smoke usage status bar truncates the session text instead of overflowing', async ({
		page,
	}) => {
		await page.setViewportSize({ width: 1100, height: 700 });
		await installMockBridge(page, fixtureWithUsage());
		await page.goto(`/#/projects/${FOO_ID}/sessions/session-uuid-001`);

		const bar = page.getByTestId('status-bar');
		const session = page.getByTestId('status-bar-session');
		await expect(session).toBeVisible();
		// At the minimum window width the content fits as it is.
		expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);

		// The provider groups sit centred on the bar, not pushed left by the
		// session text on the right.
		const offCentre = () =>
			bar.evaluate((el) => {
				const groups = [...el.querySelectorAll('[data-testid^="usage-group-"]')];
				const first = groups[0].getBoundingClientRect();
				const last = groups[groups.length - 1].getBoundingClientRect();
				const box = el.getBoundingClientRect();
				return Math.abs((first.left + last.right) / 2 - (box.left + box.right) / 2);
			});
		expect(await offCentre()).toBeLessThanOrEqual(1);

		// Squeeze the bar to the groups plus 40px a side, so the session text on
		// the right has to give way. Without `min-w-0 overflow-hidden` the bar's
		// scrollWidth would exceed its clientWidth here.
		await bar.evaluate((el) => {
			const groups = [...el.querySelectorAll('[data-testid^="usage-group-"]')];
			const span =
				groups[groups.length - 1].getBoundingClientRect().right -
				groups[0].getBoundingClientRect().left;
			// 12px padding and a 16px gap on each side of the centre column.
			el.style.width = `${Math.ceil(span) + 2 * (12 + 16 + 40)}px`;
		});
		expect(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
		expect(await session.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
		expect(await offCentre()).toBeLessThanOrEqual(1);
		await expect(page.getByTestId('usage-group-codex')).toContainText('92%');
	});

	test('@smoke OpenCode Go shows all three quota windows as used, like the others', async ({
		page,
	}) => {
		const base = fixtureWithUsage();
		await installMockBridge(page, {
			...base,
			usage: [
				...(base.usage ?? []),
				{
					agent: 'opencode',
					profileId: 'go-default',
					profileName: 'Go',
					isDefault: true,
					fiveHour: { usedPercent: 30, resetsAt: null },
					weekly: { usedPercent: 100, resetsAt: null },
					perModel: [{ label: 'Monthly', window: { usedPercent: 50, resetsAt: null } }],
					source: 'openCodeGo',
					updatedAt: Date.now(),
				},
			],
		});
		await page.goto('/');
		await expect(page.getByTestId('usage-group-opencode')).toBeVisible();
		await page.getByTestId('status-bar').click();
		const go = page
			.getByTestId('usage-popover')
			.locator('section')
			.filter({
				has: page.getByRole('heading', { name: 'OpenCode', exact: true }),
			});
		await expect(go).toContainText('30%');
		await expect(go).toContainText('100%');
		await expect(go).toContainText('Monthly');
		await expect(go).toContainText('50%');
		await expect(go).not.toContainText('remaining');
	});

	test('@smoke usage status bar is absent when turned off', async ({ page }) => {
		await page.addInitScript(() => {
			window.localStorage.setItem(
				'locus.prefs',
				JSON.stringify({ state: { showStatusBar: false }, version: 1 }),
			);
		});
		await installMockBridge(page, fixtureWithUsage());
		await page.goto('/');

		await expect(page.getByTestId('open-palette')).toBeVisible();
		await expect(page.getByTestId('status-bar')).toHaveCount(0);
	});
});
