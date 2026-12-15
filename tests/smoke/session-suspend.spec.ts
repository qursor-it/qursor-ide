/**
 * Issue #10 — a session the core suspended comes back by itself when its tab is
 * in front and the window has focus: one spawn, the old screen until the new
 * one draws, and the keys typed meanwhile delivered when the agent is ready.
 *
 * The suspension is injected as the `terminal:exit` the core emits for it.
 */
import { expect, test, type Page } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

const TERMINAL_ID = 'mock-terminal-id';

const emit = (page: Page, event: string, payload: unknown) =>
	page.evaluate(({ event, payload }) => window.__LOCUS_EMIT__?.(event, payload), {
		event,
		payload,
	});
const output = (page: Page, text: string) =>
	emit(page, 'terminal:data', { id: TERMINAL_ID, bytesB64: btoa(`${text}\r\n`) });
const calls = (page: Page, name: string) =>
	page.evaluate((name) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === name), name);

test('@smoke a suspended tab resumes once when the window comes back to it', async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	const screen = page.locator('.xterm:visible .xterm-rows');
	await output(page, 'before the suspension');
	await expect(screen).toContainText('before the suspension');

	await emit(page, 'tauri://blur', null);
	await emit(page, 'terminal:exit', {
		id: TERMINAL_ID,
		code: null,
		killed: true,
		suspended: true,
	});
	const tab = page.getByTestId('session-tabs').getByRole('tab');
	await expect(tab.locator('[title="Suspended"]')).toHaveCount(1);
	await expect(screen).toContainText('before the suspension');
	expect(await calls(page, 'terminal_spawn')).toHaveLength(1);

	await emit(page, 'tauri://focus', null);
	await expect(tab.locator('[title="Resuming…"]')).toHaveCount(1);
	await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(2);
	// The old screen until the resumed agent draws; typing into it is held.
	await expect(screen).toContainText('before the suspension');
	await page.locator('.xterm:visible').click();
	await page.keyboard.type('hi');

	await output(page, 'resumed');
	await expect(screen).toContainText('resumed');
	await expect(screen).not.toContainText('before the suspension');
	expect(await calls(page, 'terminal_write')).toHaveLength(0);

	await emit(page, 'terminal:status', {
		id: TERMINAL_ID,
		status: 'waiting_input',
		lastActivity: Date.now(),
	});
	await expect(tab.locator('[title="Waiting for input"]')).toHaveCount(1);
	await expect
		.poll(async () => (await calls(page, 'terminal_write')).map((c) => c.args?.data))
		.toEqual(['hi']);
	expect(await calls(page, 'terminal_spawn')).toHaveLength(2);
});

/** Open the session, have the core suspend it, and bring the window back: the
 *  tab is resuming, on the screen it left. */
async function resumeBehindTheOldScreen(page: Page) {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await page.locator('aside').getByText('foo').click();
	await page.getByText('Refactor the auth middleware').click();
	await output(page, 'before the suspension');
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('before the suspension');
	await emit(page, 'tauri://blur', null);
	await emit(page, 'terminal:exit', {
		id: TERMINAL_ID,
		code: null,
		killed: true,
		suspended: true,
	});
	await emit(page, 'tauri://focus', null);
	const tab = page.getByTestId('session-tabs').getByRole('tab');
	await expect(tab.locator('[title="Resuming…"]')).toHaveCount(1);
	await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(2);
}

test('@smoke the screen a session resumes behind follows the window size', async ({ page }) => {
	await resumeBehindTheOldScreen(page);
	const rows = page.locator('.xterm:visible .xterm-rows > div');
	const before = await rows.count();
	const size = page.viewportSize() as { width: number; height: number };

	await page.setViewportSize({ width: size.width, height: size.height - 200 });

	await expect.poll(() => rows.count()).toBeLessThan(before);
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('before the suspension');
});

test('@smoke coming back to a resuming tab puts the caret in the screen on show', async ({
	page,
}) => {
	await resumeBehindTheOldScreen(page);
	// Away to the project and back: the session's terminal mounts again.
	await page.getByTestId('sidebar-collapse').click();
	await page.locator('aside').getByText('foo', { exact: true }).click();
	await expect(page.locator('.xterm:visible')).toHaveCount(0);
	await page.getByTestId('session-tabs').getByRole('tab').click();

	await expect(page.locator('.xterm:visible .xterm-helper-textarea')).toBeFocused();
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('before the suspension');
	// Typed into the old screen, so held for the resumed agent.
	await page.keyboard.type('x');
	expect(await calls(page, 'terminal_write')).toHaveLength(0);

	// The resumed agent draws: its screen takes the old one's place in this pane.
	await output(page, 'resumed');
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('resumed');
});

test('@smoke a suspended tab with no screen yet waits for the window to spawn', async ({
	page,
}) => {
	// After a reload: the core suspended the session, and nothing has drawn it.
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		suspendedSessions: [{ sessionId: 'session-uuid-001', agent: 'claude', atMs: Date.now() }],
	});
	await page.goto('/');
	await emit(page, 'tauri://blur', null);
	await page.locator('aside').getByText('foo', { exact: true }).click();
	await page.getByText('Refactor the auth middleware').click();
	await expect(page.locator('.xterm:visible')).toHaveCount(1);
	const tab = page.getByTestId('session-tabs').getByRole('tab');
	await expect(tab.locator('[title="Suspended"]')).toHaveCount(1);
	// The spawn would follow the mount by a few microtasks.
	await page.waitForTimeout(300);
	expect(await calls(page, 'terminal_spawn')).toHaveLength(0);

	await emit(page, 'tauri://focus', null);
	await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
	await output(page, 'resumed');
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('resumed');
});
