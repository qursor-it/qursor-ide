import { expect, test } from '@playwright/test';
import { chooseProject, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

/**
 * The settings modal (specs/05-features.md F11).
 *
 * **Few tests, deliberately.** The suite is already at 130-odd and E1 says
 * everything else goes to the future regression lane: what is here is the way
 * in (the gear, and a deep link), the thing an explicit Save makes
 * load-bearing (Save persists, Cancel discards), and the theme, whose whole
 * effect is an attribute no unit test can see the document take. The dirty-diffing itself is
 * unit-tested in `settingsDraft.test.ts`, where it belongs.
 */
test.describe('settings', () => {
	test('@smoke visual preferences retain the selected values on save', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=appearance');
		await page.getByTestId('settings-clock24-false').click();
		await page.getByTestId('settings-nav-editor').click();
		await page.getByTestId('settings-diff-inline-true').click();
		await page.getByTestId('settings-frontmatter-open-true').click();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-appearance').click();
		await expect(page.getByTestId('settings-clock24-false')).toHaveAttribute(
			'aria-pressed',
			'true',
		);
		await page.getByTestId('settings-nav-editor').click();
		for (const id of ['settings-diff-inline-true', 'settings-frontmatter-open-true'])
			await expect(page.getByTestId(id)).toHaveAttribute('aria-pressed', 'true');
	});
	test('@smoke keyboard search and review instruction choices keep local edits', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=keyboard');
		const input = page.getByRole('searchbox', { name: 'Search shortcuts' });
		await input.fill('Ctrl+K');
		await expect(page.getByTestId('shortcut-openPalette')).toBeVisible();
		await expect(page.getByTestId('shortcut-nextTab')).toHaveCount(0);
		await page.getByTestId('settings-nav-pulls').click();
		const text = page.getByTestId('settings-pr-review-instructions');
		await page.getByTestId('review-mode-true').click();
		await text.fill('Check regressions');
		await page.getByTestId('review-mode-true').click();
		await page.getByTestId('review-mode-false').click();
		await expect(text).not.toBeEditable();
		await page.getByTestId('review-mode-true').click();
		await expect(text).toHaveValue('Check regressions');
		await page.getByTestId('settings-pr-review-reset').click();
		await expect(page.getByTestId('settings-save')).toBeDisabled();
	});
	test('@smoke agent cards, live thresholds and links between sections', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=agents');
		await page.getByTestId('settings-agent-codex-toggle').click();
		await expect(page.getByTestId('settings-codex-binary')).toBeVisible();
		await page.getByTestId('settings-nav-usage').click();
		await page.getByTestId('settings-usage-warn').fill('65');
		await expect(page.getByText('Warning at 65%')).toBeVisible();
		await page.getByTestId('settings-nav-confirmations').click();
		await page.getByRole('button', { name: /Sessions .*→/ }).click();
		await page.getByTestId('settings-quit-sessions-stop').click();
		await expect(page.getByTestId('settings-dirty-sessions')).toBeVisible();
		await page.getByTestId('settings-nav-advanced').click();
		await page.getByRole('button', { name: /About .*→/ }).click();
		await expect(page.getByTestId('settings-about-version')).toBeVisible();
	});

	test('@smoke settings search preserves the draft across sections', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=appearance');
		await page.getByTestId('settings-theme-dark').click();
		await page.keyboard.press('/');
		const search = page.getByRole('searchbox', { name: 'Search settings' });
		await expect(search).toBeFocused();
		await search.fill('missing-setting');
		await expect(page.getByText('No matching settings')).toBeVisible();
		await search.fill('notifications');
		await search.press('Enter');
		await expect(page.getByTestId('settings-nav-sessions')).toHaveAttribute('aria-current', 'page');
		await expect(search).toHaveValue('');
		await expect(page.getByTestId('settings-dirty-appearance')).toBeVisible();
		await page.getByTestId('settings-nav-appearance').click();
		await expect(page.getByTestId('settings-theme-dark')).toHaveAttribute('aria-pressed', 'true');
	});
	test('@smoke the gear opens it and ?settings= deep-links a section', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			claudeCli: { installed: true, binaryPath: '/opt/homebrew/bin/claude', version: '0.2.34' },
		});
		await page.goto('/');

		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await page.getByTestId('open-settings').click();

		const modal = page.getByTestId('settings-modal');
		await expect(modal).toBeVisible();
		// Agents exposes detection status and the selected executable.
		await expect(modal.getByTestId('settings-agent-claude-badge')).toHaveText(/active/i);
		await modal.getByTestId('settings-agent-claude-toggle').click();
		await expect(modal.getByText('/opt/homebrew/bin/claude')).toBeVisible();
		// The state is in the URL, which is what gives deep links and back-closes.
		await expect(page).toHaveURL(/[?&]settings=agents/);

		// Esc dismisses, silently — it is a deliberate gesture that already means
		// "back out".
		await page.keyboard.press('Escape');
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await expect(page).not.toHaveURL(/settings=/);

		// And a hand-written URL opens the section it names, on reload as well as
		// on navigation — the whole reason the param exists.
		await page.goto('/?settings=editor');
		await expect(page.getByTestId('settings-modal')).toBeVisible();
		await expect(page.getByTestId('settings-diff-inline')).toBeVisible();
		await expect(page.getByTestId('settings-frontmatter-open')).toBeVisible();
		await expect(page.getByTestId('settings-nav-editor')).toHaveAttribute('aria-current', 'page');

		// A section nobody has built is not a section: the param is validated on
		// the root route exactly as `?file=`'s diff mode is. `appearance` was the
		// example until 2026-08-29 and `advanced` until 2026-09-23, when each got
		// its content.
		await page.goto('/?settings=network');
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
	});

	test('@smoke the update channel saves under Advanced and About names it', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		// Unset is stable (ADR-0064), and About says so before anything is chosen.
		await page.goto('/?settings=about');
		await expect(page.getByTestId('settings-about-channel')).toHaveText('Stable');

		await page.getByTestId('settings-nav-advanced').click();
		const channel = page.getByTestId('settings-update-channel');
		await expect(channel).toHaveText(/Stable/);
		await expect(page.getByTestId('settings-update-channel-stable')).toHaveAttribute(
			'aria-pressed',
			'true',
		);
		await page.getByTestId('settings-update-channel-alpha').click();
		await expect(page.getByTestId('settings-dirty-advanced')).toBeVisible();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		// Reopened in place rather than by URL: a navigation reloads the mock
		// bridge's fixture, and the setting was written into this page's copy.
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-about').click();
		await expect(page.getByTestId('settings-about-channel')).toHaveText('Alpha');
	});

	test('@smoke usage section saves the endpoint toggle', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=usage');

		await expect(page.getByTestId('settings-show-status-bar')).toBeChecked();
		await expect(page.getByTestId('settings-usage-status-line')).toBeChecked();
		const endpoint = page.getByTestId('settings-usage-endpoint');
		await expect(endpoint).not.toBeChecked();
		await endpoint.click();
		await page.getByTestId('settings-usage-status-line').click();
		await expect(page.getByTestId('settings-dirty-usage')).toBeVisible();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		const sets = calls.filter((c) => c.name === 'set_setting').map((c) => c.args);
		expect(sets).toContainEqual({ key: 'usageClaudeEndpoint', value: 'on' });
		expect(sets).toContainEqual({ key: 'usageStatusLine', value: 'off' });
	});

	test('@smoke the confirmations copy says when each one asks', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/?settings=confirmations');
		// The quit dialog asks while an agent session is open (ADR-0130).
		const note = page.getByTestId('settings-quit-note');
		await expect(note).toContainText('whenever an agent session is open');
		await expect(note).not.toContainText('always');
		// And the close switch names no one agent: Codex sessions ask too (F30).
		await expect(page.getByText('Only while its agent is working')).toBeVisible();
		await expect(page.getByTestId('settings-modal')).not.toContainText('Claude is working');
	});

	test('@smoke Save persists and Cancel discards', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			claudeCli: { installed: true, binaryPath: '/opt/homebrew/bin/claude', version: '0.2.34' },
		});
		await page.goto('/?settings=confirmations');

		const save = page.getByTestId('settings-save');
		// Save *is* the unsaved-changes indicator, so it starts disabled.
		await expect(save).toBeDisabled();

		const confirmClose = page.getByTestId('settings-confirm-close');
		await expect(confirmClose).toHaveAttribute('aria-checked', 'true');
		await confirmClose.click();

		// A dot says *which* section holds the edit — with one Save button and four
		// sections, "something is unsaved" without "where" makes you hunt.
		await expect(page.getByTestId('settings-dirty-confirmations')).toBeVisible();
		await expect(save).toBeEnabled();

		// Cancel discards in silence, and reopening shows the stored value.
		await page.getByRole('button', { name: 'Cancel' }).click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);
		await page.goto('/?settings=confirmations');
		await expect(page.getByTestId('settings-confirm-close')).toHaveAttribute(
			'aria-checked',
			'true',
		);

		// Now the same edit, saved.
		await page.getByTestId('settings-confirm-close').click();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		// Persisted, so it survives a full reload rather than living in React
		// state — `prefsStore` is on localStorage for exactly this.
		await page.reload();
		await page.goto('/?settings=confirmations');
		await expect(page.getByTestId('settings-confirm-close')).toHaveAttribute(
			'aria-checked',
			'false',
		);
		// …and the switch it does not share a row with is untouched.
		await expect(page.getByTestId('settings-confirm-middle-click')).toHaveAttribute(
			'aria-checked',
			'true',
		);
	});

	test('@smoke the theme is light by default, and System follows the OS', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		const html = page.locator('html');

		// Light by default, whatever the OS says (ADR-0096).
		await page.emulateMedia({ colorScheme: 'dark' });
		await page.goto('/');
		await expect(html).toHaveAttribute('data-theme', 'light');

		// System moves with the OS appearance without a reload.
		await page.goto('/?settings=appearance');
		await page.getByTestId('settings-theme-system').click();
		await page.getByTestId('settings-save').click();
		await expect(html).toHaveAttribute('data-theme', 'dark');
		await page.emulateMedia({ colorScheme: 'light' });
		await expect(html).toHaveAttribute('data-theme', 'light');

		// A choice holds against the OS, and survives a reload.
		await page.goto('/?settings=appearance');
		await page.getByTestId('settings-theme-dark').click();
		await page.getByTestId('settings-save').click();
		await expect(html).toHaveAttribute('data-theme', 'dark');
		await page.reload();
		await expect(html).toHaveAttribute('data-theme', 'dark');
	});
});

/**
 * Terminal appearance (ADR-0082): a saved size reaches a live terminal, and
 * survives a reload.
 *
 * A Linux user agent, because `.xterm-rows` is the DOM renderer's and on a
 * Windows user agent the focused terminal draws on WebGL, which has no rows to
 * read a font size from.
 */
test.describe('terminal settings', () => {
	test.use({
		userAgent:
			'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML) Chrome/130.0 Safari/537.36',
	});

	test('@smoke a saved size and cursor reach the open terminal and survive a reload', async ({
		page,
	}) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await chooseProject(page, 'foo');
		await page.getByText('Refactor the auth middleware').click();
		const rows = page.locator('.xterm-rows:visible');
		await expect(rows).toBeVisible();
		// The 13px everyone had before this was a setting is still the default.
		await expect(rows).toHaveCSS('font-size', '13px');

		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-terminal').click();
		await page.getByTestId('settings-terminal-size').click();
		await page.getByTestId('settings-terminal-size-16').click();

		await page.getByTestId('settings-terminal-cursor-block').click();
		await expect(page.getByTestId('settings-dirty-terminal')).toBeVisible();
		await page.getByTestId('settings-save').click();
		await expect(page.getByTestId('settings-modal')).toHaveCount(0);

		// Live: the terminal that was already open took the new size.
		await expect(rows).toHaveCSS('font-size', '16px');

		// The session tab is restored by the reload (F16), so the terminal is there.
		await page.reload();
		await expect(page.locator('.xterm-rows:visible')).toHaveCSS('font-size', '16px');
		// The cursor is not visible in a DOM row until focus, so the saved value
		// is read back where it is set.
		await page.getByTestId('open-settings').click();
		await page.getByTestId('settings-nav-terminal').click();
		await expect(page.getByTestId('settings-terminal-cursor-block')).toHaveAttribute(
			'aria-pressed',
			'true',
		);
	});
});

test('@smoke saves and removes the OpenCode Go key from Usage settings', async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/?settings=usage');
	const key = page.getByLabel('OpenCode Go API key');
	const save = page.getByRole('button', { name: 'Save key', exact: true });
	await expect(key).toHaveAttribute('type', 'password');
	await key.fill('synthetic-go-key');
	await save.click();
	await expect(key).toHaveValue('');
	await expect(page.getByText('Saved in vault')).toBeVisible();

	await page.keyboard.press('Escape');
	await page.getByTestId('open-settings').click();
	await page.getByTestId('settings-nav-usage').click();
	await expect(page.getByText('Saved in vault')).toBeVisible();
	await expect(key).toHaveValue('');
	await page.getByRole('button', { name: 'Remove', exact: true }).click();
	const confirmation = page.getByRole('dialog', { name: 'Remove OpenCode Go API key?' });
	await confirmation.getByRole('button', { name: 'Remove key' }).click();
	await expect(page.getByText('No key saved')).toBeVisible();
});
