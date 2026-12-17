/**
 * The quit dialog (ADR-0020): where Rust says the core can outlive the app
 * (`keepSupported`) it offers to leave the agent sessions running, elsewhere
 * only to stop them. The close itself is Rust's; the dialog is opened with the
 * `app:quit-requested` it emits.
 */
import { expect, test, type Page } from '@playwright/test';
import { fixtureOneProjectOneSession, installMockBridge } from './fixtures';

const requestQuit = (
	page: Page,
	keepSupported: boolean,
	coreSharesAppJob = false,
	chatActive = false,
) =>
	page.evaluate(
		([keepSupported, coreSharesAppJob, chatActive]) =>
			window.__LOCUS_EMIT__?.('app:quit-requested', {
				chatActive,
				liveCount: 3,
				workingCount: 0,
				agentCount: 2,
				stale: false,
				keepSupported,
				coreSharesAppJob,
			}),
		[keepSupported, coreSharesAppJob, chatActive],
	);
const JOB_NOTE = "Sessions can't outlive the app while the core runs inside its launcher's job.";
const calls = (page: Page, name: string) =>
	page.evaluate((name) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === name), name);

test.describe('where the core can outlive the app', () => {
	test('@smoke leaving the sessions running, remembered', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await requestQuit(page, true);

		const dialog = page.getByRole('dialog');
		await expect(dialog).toContainText(
			'2 agent sessions are still open. Leave them running in the background, or stop them all?',
		);
		await expect(dialog).toContainText('Stop all also ends footer shells and SSH tabs');
		await expect(dialog.getByRole('button', { name: 'Leave them running' })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Stop all' })).toBeVisible();
		await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeVisible();

		await dialog.getByLabel('Remember my choice').click();
		await dialog.getByRole('button', { name: 'Leave them running' }).click();
		await expect.poll(async () => (await calls(page, 'app_quit_keep')).length).toBe(1);
		expect((await calls(page, 'set_setting')).map((c) => c.args)).toEqual([
			{ key: 'quitSessions', value: 'keep' },
		]);
		expect(await calls(page, 'app_quit_confirmed')).toHaveLength(0);
	});
});

test('@smoke elsewhere the dialog only stops, and remembers nothing unasked', async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await requestQuit(page, false);

	const dialog = page.getByRole('dialog');
	await expect(dialog.getByRole('button', { name: 'Leave them running' })).toHaveCount(0);
	await expect(dialog).not.toContainText(JOB_NOTE);
	await dialog.getByRole('button', { name: 'Stop all' }).click();
	await expect.poll(async () => (await calls(page, 'app_quit_confirmed')).length).toBe(1);
	expect(await calls(page, 'set_setting')).toHaveLength(0);
});

test("@smoke a core in the app's job offers no keep and says why", async ({ page }) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await requestQuit(page, false, true);

	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText(JOB_NOTE);
	await expect(dialog.getByRole('button', { name: 'Leave them running' })).toHaveCount(0);
	await expect(dialog.getByRole('button', { name: 'Stop all' })).toBeVisible();
});

test('@smoke quitting with active chats explains what stops and lets the user cancel', async ({
	page,
}) => {
	await installMockBridge(page, fixtureOneProjectOneSession());
	await page.goto('/');
	await requestQuit(page, true, false, true);
	const dialog = page.getByRole('dialog');
	await expect(dialog).toContainText('Quitting stops all active Unified Chat requests.');
	await expect(dialog.getByText('Keep terminals and stop chats')).toBeVisible();
	await expect(dialog.getByRole('checkbox')).toHaveCount(0);
	await dialog.getByText('Cancel').click();
	await expect(dialog).toBeHidden();
	expect(await calls(page, 'app_quit_confirmed')).toHaveLength(0);
});
