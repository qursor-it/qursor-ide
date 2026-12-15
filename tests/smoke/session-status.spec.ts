/**
 * F10 — the dot means something now.
 *
 * The Rust side owns *deriving* the state from Claude's terminal title
 * (`services::osc_title`); these tests own what the renderer does with it once
 * `terminal:status` arrives. Nothing covered that before: every dot was green
 * from spawn to exit, so a listener that dropped the event on the floor looked
 * identical to a working one.
 *
 * `terminal:status` is injected through `window.__LOCUS_EMIT__`, the same
 * hook `pending-session.spec.ts` uses for `sessions:changed`.
 */
import { expect, test } from '@playwright/test';
import {
	openProjects,
	chooseProject,
	fixtureOneProjectOneSession,
	installMockBridge,
} from './fixtures';

const TERMINAL_ID = 'mock-terminal-id';

/** Open the fixture's only session, so there is a live PTY with a dot. */
async function openSession(page: import('@playwright/test').Page) {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await chooseProject(page, 'foo');
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toBeVisible();
}

async function emitStatus(
	page: import('@playwright/test').Page,
	status: 'working' | 'waiting_input' | 'stopped',
) {
	await page.evaluate(
		({ id, status }) => {
			window.__LOCUS_EMIT__?.('terminal:status', {
				id,
				status,
				lastActivity: Date.now(),
			});
		},
		{ id: TERMINAL_ID, status },
	);
}

test('@smoke a status event moves every dot for that session', async ({ page }) => {
	await openSession(page);

	// Spawned sessions start as working — Claude is booting, and it is also what
	// the dot did before F10, so a launch looks no different than it used to.
	await expect(page.locator('main header [title="Working"]')).toHaveCount(1);

	await emitStatus(page, 'waiting_input');

	// The header, the sidebar and the tab strip all describe the same session, so
	// all three move together or one of them is lying.
	await expect(page.locator('main header [title="Waiting for input"]')).toHaveCount(1);
	await openProjects(page);
	await expect(page.locator('aside [title="Waiting for input"]')).not.toHaveCount(0);
	await expect(page.locator('header [title="Waiting for input"]').first()).toBeVisible();
	await expect(page.locator('[title="Working"]')).toHaveCount(0);

	// And back, because a turn starting again has to be visible too — a
	// one-way flip would look correct until the second prompt.
	await emitStatus(page, 'working');
	await expect(page.locator('main header [title="Working"]')).toHaveCount(1);
});

test('@smoke the tab carries the status as a dot', async ({ page }) => {
	await openSession(page);
	await emitStatus(page, 'waiting_input');

	// A dot on the tab itself: inside a project's group the chip names the
	// project, so the avatar badge the tab used to wear is gone (F16, ADR-0080).
	const dot = page
		.getByTestId('session-tabs')
		.getByRole('tab')
		.locator('[title="Waiting for input"]');
	await expect(dot).toHaveCount(1);
});

test('@smoke closing a session that is working asks first', async ({ page }) => {
	await openSession(page);
	await emitStatus(page, 'working');

	await page.getByRole('button', { name: 'Close session' }).click();
	await expect(page.getByText('Close this session?')).toBeVisible();

	// Still live: the question has not been answered.
	await expect(page.locator('.xterm:visible')).toBeVisible();
	await page.getByRole('button', { name: 'Keep it running' }).click();
	await expect(page.getByText('Close this session?')).toHaveCount(0);
});

test('@smoke closing a session that is waiting does not ask', async ({ page }) => {
	// The whole reason F10 exists: the dialog claims "any work in progress is
	// lost", and when Claude has handed back there is none to lose.
	await openSession(page);
	await emitStatus(page, 'waiting_input');

	await page.getByRole('button', { name: 'Close session' }).click();
	await expect(page.getByText('Close this session?')).toHaveCount(0);
	// It closed rather than merely skipping the dialog — the header goes back to
	// offering a way to start the session again.
	await expect(page.locator('main header [title="Waiting for input"]')).toHaveCount(0);
});

test('@smoke the tab strip skips the confirm on the same rule', async ({ page }) => {
	// Two surfaces close a session and they used to disagree about whether to
	// ask at all. `needsCloseConfirm` is shared so they cannot drift again.
	await openSession(page);
	await emitStatus(page, 'waiting_input');

	await page
		.locator('header')
		.getByRole('button', { name: /^Close / })
		.first()
		.click();
	await expect(page.getByText('Close this session?')).toHaveCount(0);
});

async function emitWindow(
	page: import('@playwright/test').Page,
	event: 'tauri://blur' | 'tauri://focus',
) {
	await page.evaluate((event) => window.__LOCUS_EMIT__?.(event, null), event);
}

test('@smoke a session that wants you while the window is away turns red until seen', async ({
	page,
}) => {
	await openSession(page);
	await emitStatus(page, 'working');

	// Looking at it: going idle is not news.
	await emitStatus(page, 'waiting_input');
	await expect(page.locator('[data-unseen]')).toHaveCount(0);

	// Away: the same transition marks it, on the tab and in the sidebar (F32).
	await emitStatus(page, 'working');
	await emitWindow(page, 'tauri://blur');
	await emitStatus(page, 'waiting_input');
	await expect(page.getByTestId('session-tabs').locator('[data-unseen]')).toHaveCount(1);
	await openProjects(page);
	await expect(page.locator('aside [data-unseen]')).not.toHaveCount(0);
	await page.keyboard.press('Escape');

	// Back: it is the session in front, so coming back is seeing it.
	await emitWindow(page, 'tauri://focus');
	await expect(page.locator('[data-unseen]')).toHaveCount(0);
});

test('@smoke a session you are not looking at turns red everywhere until opened', async ({
	page,
}) => {
	await openSession(page);
	await emitStatus(page, 'working');

	// Leave the session for the project's own page; its tab stays open.
	await page.getByTestId('sidebar-collapse').click();
	await page.locator('aside nav').getByText('foo').click();
	await expect(page.getByTestId('session-tabs').getByRole('tab')).toHaveCount(1);

	// Not the active session, so going idle is news even in a focused window.
	await emitStatus(page, 'waiting_input');
	await expect(page.getByTestId('session-tabs').locator('[data-unseen]')).toHaveCount(1);
	await openProjects(page);
	await expect(page.locator('aside [data-unseen]')).not.toHaveCount(0);
	await expect(page.getByTestId('project-icon').locator('[data-unseen]')).not.toHaveCount(0);
	await page.keyboard.press('Escape');

	// Opening it is seeing it.
	await page.getByTestId('session-tabs').getByRole('tab').click();
	await expect(page.locator('[data-unseen]')).toHaveCount(0);
});
