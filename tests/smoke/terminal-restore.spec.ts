/**
 * Plan 2 — sessions outlive the app: a terminal the core already runs at boot
 * (after an app restart or a reload) is adopted, not spawned again, and its tab
 * comes back with the screen it had, which the core sends as a snapshot.
 */
import { expect, test } from '@playwright/test';
import { openProjects, FOO_ID, fixtureOneProjectOneSession, installMockBridge } from './fixtures';

test('@smoke an adopted terminal shows its screen as it was', async ({ page }) => {
	await installMockBridge(page, {
		...fixtureOneProjectOneSession(),
		liveTerminals: [
			{
				id: 'live-terminal',
				sessionId: 'session-uuid-001',
				projectId: FOO_ID,
				status: 'waiting_input',
				lastActivity: Date.now(),
				kind: 'agent',
				clientKey: null,
				cwd: '/home/alice/code/foo',
				agent: 'claude',
			},
		],
	});
	await page.goto('/');
	await openProjects(page);
	await page.getByRole('button', { name: 'Expand foo' }).click();
	await page.getByRole('link', { name: /Refactor the auth middleware/ }).click();
	await expect(page.locator('.xterm:visible .xterm-rows')).toContainText('restored screen');
	const spawns = await page.evaluate(() =>
		(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === 'terminal_spawn'),
	);
	expect(spawns).toEqual([]);
});
