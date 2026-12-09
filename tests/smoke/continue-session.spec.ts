import { type Page, expect, test } from '@playwright/test';
import {
	FOO_ID,
	type TestFixture,
	fixtureOneProjectOneSession,
	installMockBridge,
} from './fixtures';

/**
 * "Continue with…" (specs/05-features.md F53, ADR-0150): hand a Claude session
 * over to Codex from the sidebar row's menu. The core renders the summary; what
 * the renderer owes is a new Codex session that starts with it, and the way back.
 */
const SESSION_ID = 'session-uuid-001';
const SESSION_TITLE = 'Refactor the auth middleware';
const NEW_ID = 'handoff-session-002';
const PROMPT = 'You are continuing a session that Claude started.';

function fixture(): TestFixture {
	const installed = (binary: string) => ({
		installed: true,
		binaryPath: `/usr/local/bin/${binary}`,
		version: '1.0.0',
	});
	return {
		...fixtureOneProjectOneSession(),
		claudeCli: installed('claude'),
		codexCli: installed('codex'),
		handoff: {
			sessionId: NEW_ID,
			agent: 'codex',
			prompt: PROMPT,
			cwd: '/home/alice/code/foo',
			worktree: null,
			omitted: 0,
		},
		handoffOrigins: {
			[NEW_ID]: { fromSessionId: SESSION_ID, fromAgent: 'claude', createdAt: Date.now() },
		},
	};
}

async function openRowMenu(page: Page) {
	await page.goto('/');
	await page.getByRole('button', { name: 'Expand foo' }).click();
	await page
		.getByTestId(`sidebar-sessions-${FOO_ID}`)
		.getByRole('link', { name: new RegExp(SESSION_TITLE) })
		.click({ button: 'right' });
}

function calls(page: Page, name: string) {
	return page.evaluate(
		(n) => (window.__FACTORAI_TEST_CALLS__ ?? []).filter((c) => c.name === n),
		name,
	);
}

test.describe('continue a session with another agent', () => {
	test('@smoke Continue with → Codex starts Codex with the hand-off prompt', async ({ page }) => {
		await installMockBridge(page, fixture());
		await openRowMenu(page);

		const trigger = page.getByTestId(`continue-session-${SESSION_ID}`);
		await trigger.click();
		// The session's own agent is not offered.
		await expect(page.getByTestId(`continue-session-${SESSION_ID}-claude`)).toHaveCount(0);
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		await expect(page).toHaveURL(new RegExp(`/projects/${FOO_ID}/sessions/${NEW_ID}`));
		const handoff = (await calls(page, 'session_handoff'))[0];
		expect(handoff?.args).toMatchObject({
			projectId: FOO_ID,
			sessionId: SESSION_ID,
			agent: 'codex',
		});

		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBeGreaterThan(0);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as {
			initialPrompt?: string;
			agent?: string;
			cwd?: string;
		};
		expect(opts).toMatchObject({
			initialPrompt: PROMPT,
			agent: 'codex',
			cwd: '/home/alice/code/foo',
		});

		const strip = page.getByTestId('handoff-origin-strip');
		await expect(strip).toContainText('Continued from Claude');
		await strip.getByRole('button', { name: new RegExp(`Back to ${SESSION_TITLE}`) }).click();
		await expect(page).toHaveURL(new RegExp(`/sessions/${SESSION_ID}`));
	});

	test('@smoke Continue with is disabled while the agent is working', async ({ page }) => {
		await installMockBridge(page, {
			...fixture(),
			liveTerminals: [
				{
					id: 'live-1',
					sessionId: SESSION_ID,
					projectId: FOO_ID,
					status: 'working',
					lastActivity: Date.now(),
					kind: 'agent',
					clientKey: null,
					cwd: '/home/alice/code/foo',
					agent: 'claude',
				},
			],
		});
		await openRowMenu(page);

		const trigger = page.getByTestId(`continue-session-${SESSION_ID}`);
		await expect(trigger).toHaveAttribute('data-disabled', '');
		await expect(trigger).toContainText('agent is working');
		expect(await calls(page, 'session_handoff')).toHaveLength(0);
	});

	test('@smoke a refused hand-off says why, under the row', async ({ page }) => {
		await installMockBridge(page, {
			...fixture(),
			handoffFails: { kind: 'Conflict', message: 'the agent is answering a permission prompt' },
		});
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		const alert = page.getByRole('alert').filter({ hasText: 'Could not continue' });
		await expect(alert).toContainText('permission prompt');
		await expect(page).not.toHaveURL(new RegExp(`/sessions/${NEW_ID}`));
		await alert.getByRole('button', { name: 'Dismiss' }).click();
		await expect(alert).toHaveCount(0);
	});

	test('@smoke a worktree source pins the new session to that checkout', async ({ page }) => {
		const root = '/home/alice/code/foo';
		const wt = '/home/alice/code/foo-wt';
		const base = fixture();
		await installMockBridge(page, {
			...base,
			handoff: { ...base.handoff!, cwd: wt, worktree: `${wt}/` },
			gitWorktrees: {
				[root]: [
					{
						path: root,
						name: null,
						branch: 'main',
						head: 'a',
						isMain: true,
						locked: false,
						prunable: false,
						exists: true,
					},
					{
						path: wt,
						name: 'foo-wt',
						branch: 'feat/x',
						head: 'b',
						isMain: false,
						locked: false,
						prunable: false,
						exists: true,
					},
				],
			},
		});
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		await expect(page).toHaveURL(new RegExp(`/sessions/${NEW_ID}`));
		await expect
			.poll(async () => (await calls(page, 'set_session_worktree'))[0]?.args)
			.toEqual({ sessionId: NEW_ID, projectPath: root, path: `${wt}/` });
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBeGreaterThan(0);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as { cwd?: string };
		expect(opts.cwd).toBe(wt);
	});

	test('@smoke an OpenCode session has no Continue with', async ({ page }) => {
		const base = fixture();
		const [session] = base.sessionsByProject?.[FOO_ID] ?? [];
		await installMockBridge(page, {
			...base,
			opencodeCli: base.codexCli,
			sessionsByProject: { [FOO_ID]: [{ ...session!, agent: 'opencode' }] },
		});
		await openRowMenu(page);
		await expect(page.getByTestId(`pin-session-${SESSION_ID}`)).toBeVisible();
		await expect(page.getByTestId(`continue-session-${SESSION_ID}`)).toHaveCount(0);
	});
});
