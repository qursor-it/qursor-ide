import { type Page, expect, test } from '@playwright/test';
import {
	openProjects,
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
	await openProjects(page);
	await page.getByRole('button', { name: 'Expand foo' }).click();
	await page
		.getByTestId(`sidebar-sessions-${FOO_ID}`)
		.getByRole('link', { name: new RegExp(SESSION_TITLE) })
		.click({ button: 'right' });
}

function sourceLink(page: Page) {
	return page
		.getByTestId(`sidebar-sessions-${FOO_ID}`)
		.getByRole('link', { name: new RegExp(SESSION_TITLE) });
}

/** Mid-turn, "Continue with Codex when this turn ends". */
async function queueCodex(page: Page) {
	await openRowMenu(page);
	await page.getByTestId(`continue-session-${SESSION_ID}`).click();
	await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();
	await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toBeVisible();
}

const EARLIER_ID = 'codex-session-000';

/** The source, live and mid-turn. */
function working() {
	return {
		id: 'live-1',
		sessionId: SESSION_ID,
		projectId: FOO_ID,
		status: 'working' as const,
		lastActivity: Date.now(),
		kind: 'agent' as const,
		clientKey: null,
		cwd: '/home/alice/code/foo',
		agent: 'claude' as const,
	};
}

function setStatus(page: Page, status: string) {
	return page.evaluate(
		(s) =>
			window.__LOCUS_EMIT__?.('terminal:status', {
				id: 'live-1',
				status: s,
				lastActivity: Date.now(),
			}),
		status,
	);
}

/** An earlier Codex session the hand-off goes back to (ADR-0152). */
function withEarlier(
	base: TestFixture,
	flags: { resumed: boolean; delivered: boolean },
): TestFixture {
	const [session] = base.sessionsByProject?.[FOO_ID] ?? [];
	return {
		...base,
		sessionsByProject: {
			[FOO_ID]: [
				session!,
				{ ...session!, id: EARLIER_ID, title: 'Earlier Codex work', agent: 'codex' },
			],
		},
		handoff: { ...base.handoff!, sessionId: EARLIER_ID, ...flags },
	};
}

function calls(page: Page, name: string) {
	return page.evaluate(
		(n) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === n),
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

	test('@smoke mid-turn, Continue with waits for the turn to end, once', async ({ page }) => {
		await installMockBridge(page, { ...fixture(), liveTerminals: [working()] });
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		const item = page.getByTestId(`continue-session-${SESSION_ID}-codex`);
		await expect(item).toHaveText('Continue with Codex when this turn ends');
		await item.click();

		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toBeVisible();
		expect(await calls(page, 'session_handoff')).toHaveLength(0);

		await setStatus(page, 'waiting_input');
		await expect.poll(async () => (await calls(page, 'session_handoff')).length).toBe(1);
		await setStatus(page, 'working');
		await setStatus(page, 'waiting_input');
		await page.waitForTimeout(300);
		expect(await calls(page, 'session_handoff')).toHaveLength(1);
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toHaveCount(0);
		// Fired while the user was elsewhere: the view stays where they are.
		await expect(page).not.toHaveURL(new RegExp(`/sessions/${NEW_ID}`));
		// ...but the target still starts, headless, and its row shows it.
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as object;
		expect(opts).toMatchObject({
			sessionId: NEW_ID,
			initialPrompt: PROMPT,
			agent: 'codex',
			cwd: '/home/alice/code/foo',
		});
		await expect(
			page.getByTestId(`sidebar-sessions-${FOO_ID}`).locator(`a[href$="/sessions/${NEW_ID}"]`),
		).toBeVisible();
	});

	test('@smoke a waiting hand-off back to an earlier session restarts it in the background', async ({
		page,
	}) => {
		await installMockBridge(page, {
			...withEarlier(fixture(), { resumed: true, delivered: false }),
			liveTerminals: [working()],
		});
		await queueCodex(page);
		await setStatus(page, 'waiting_input');

		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as object;
		expect(opts).toMatchObject({ sessionId: EARLIER_ID, initialPrompt: PROMPT });
		await expect(page).not.toHaveURL(new RegExp(`/sessions/${EARLIER_ID}`));
	});

	test('@smoke a waiting hand-off to an earlier session still running replaces its old terminal', async ({
		page,
	}) => {
		await installMockBridge(page, {
			...withEarlier(fixture(), { resumed: true, delivered: false }),
			liveTerminals: [
				working(),
				{ ...working(), id: 'live-2', sessionId: EARLIER_ID, agent: 'codex' as const },
			],
		});
		await queueCodex(page);
		await setStatus(page, 'waiting_input');

		// The old PTY never reports its exit within the grace, so the start goes
		// ahead without it (ADR-0153): the pooled terminal must not still own the
		// session, or nothing spawns.
		await expect
			.poll(async () => (await calls(page, 'terminal_spawn')).length, { timeout: 10_000 })
			.toBe(1);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as object;
		expect(opts).toMatchObject({ sessionId: EARLIER_ID, initialPrompt: PROMPT });

		// Its exit lands after the new start: it must not tear the new one down.
		await page.evaluate(() =>
			window.__LOCUS_EMIT__?.('terminal:exit', {
				id: 'live-2',
				code: null,
				killed: true,
				suspended: true,
			}),
		);
		await page.waitForTimeout(300);
		expect(await calls(page, 'terminal_spawn')).toHaveLength(1);
		await expect(page).not.toHaveURL(new RegExp(`/sessions/${EARLIER_ID}`));
	});

	test('@smoke a waiting hand-off from a worktree pins the checkout and spawns in it', async ({
		page,
	}) => {
		const wt = '/home/alice/code/foo-wt';
		const base = fixture();
		await installMockBridge(page, {
			...base,
			liveTerminals: [working()],
			handoff: { ...base.handoff!, cwd: wt, worktree: `${wt}/` },
		});
		await queueCodex(page);
		await setStatus(page, 'waiting_input');

		await expect
			.poll(async () => (await calls(page, 'set_session_worktree'))[0]?.args)
			.toMatchObject({ sessionId: NEW_ID, path: `${wt}/` });
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as { cwd?: string };
		expect(opts.cwd).toBe(wt);
		await expect(page).not.toHaveURL(new RegExp(`/sessions/${NEW_ID}`));
	});

	test('@smoke a waiting hand-off goes there if the user is still on the source', async ({
		page,
	}) => {
		await installMockBridge(page, { ...fixture(), liveTerminals: [working()] });
		await queueCodex(page);
		await sourceLink(page).click();
		await expect(page).toHaveURL(new RegExp(`/sessions/${SESSION_ID}`));

		await setStatus(page, 'waiting_input');
		await expect(page).toHaveURL(new RegExp(`/sessions/${NEW_ID}`));
	});

	test('@smoke deleting the source drops its waiting hand-off', async ({ page }) => {
		await installMockBridge(page, { ...fixture(), liveTerminals: [working()] });
		await queueCodex(page);
		await sourceLink(page).click({ button: 'right' });
		await page.getByTestId(`delete-session-${SESSION_ID}`).click();
		await page.getByTestId('confirm-delete-session-yes').click();
		// The kill ends the turn while the row is still there.
		await setStatus(page, 'stopped');
		await expect(sourceLink(page)).toHaveCount(0);
		expect(await calls(page, 'session_handoff')).toHaveLength(0);
	});

	test('@smoke a delegate retired while a hand-off waits drops the wish', async ({ page }) => {
		await installMockBridge(page, { ...fixture(), liveTerminals: [working()] });
		await queueCodex(page);

		const delegations = (retired: { sessionId: string; parentSessionId: string }[]) =>
			page.evaluate(
				({ retired, projectId }) => {
					const fx = window.__LOCUS_TEST__;
					if (fx) fx.delegations = { active: [], retired };
					window.__LOCUS_EMIT__?.('delegations:changed', { projectId });
				},
				{ retired, projectId: FOO_ID },
			);
		// Retired: its row leaves the list, and only the store still knows the wish.
		await delegations([{ sessionId: SESSION_ID, parentSessionId: 'parent-x' }]);
		await expect(sourceLink(page)).toHaveCount(0);
		// The row comes back; a wish that survived would fire on the turn's end.
		await delegations([]);
		await expect(sourceLink(page)).toBeVisible();
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toHaveCount(0);

		await setStatus(page, 'waiting_input');
		await page.waitForTimeout(300);
		expect(await calls(page, 'session_handoff')).toHaveLength(0);
	});

	test('@smoke a waiting hand-off refused as busy says why and retries', async ({ page }) => {
		await page.clock.install();
		await installMockBridge(page, { ...fixture(), liveTerminals: [working()] });
		await queueCodex(page);
		await page.evaluate(() => {
			window.__LOCUS_TEST__!.handoffFails = {
				kind: 'Conflict',
				message: 'the earlier Codex session is busy',
			};
		});

		await setStatus(page, 'waiting_input');
		const alert = page.getByRole('alert').filter({ hasText: 'Could not continue' });
		await expect(alert).toContainText('busy');
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toBeVisible();

		await page.evaluate(() => {
			delete window.__LOCUS_TEST__!.handoffFails;
		});
		await page.clock.fastForward(15_000);
		await expect.poll(async () => (await calls(page, 'session_handoff')).length).toBe(2);
		await expect(alert).toHaveCount(0);
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toHaveCount(0);
	});

	test('@smoke a choice the core refuses as busy waits and retries', async ({ page }) => {
		await page.clock.install();
		const busy = 'Claude Code has background shells or loops running; continue when they end';
		await installMockBridge(page, {
			...fixture(),
			liveTerminals: [{ ...working(), status: 'waiting_input' as const }],
			handoffFails: { kind: 'Conflict', message: busy },
		});
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		const alert = page.getByRole('alert').filter({ hasText: 'Could not continue' });
		await expect(alert).toContainText('background shells');
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toBeVisible();

		await page.evaluate(() => {
			delete window.__LOCUS_TEST__!.handoffFails;
		});
		await page.clock.fastForward(15_000);
		await expect.poll(async () => (await calls(page, 'session_handoff')).length).toBe(2);
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toHaveCount(0);
	});

	test('@smoke dismissing a refused waiting hand-off cancels it', async ({ page }) => {
		await page.clock.install();
		await installMockBridge(page, {
			...fixture(),
			liveTerminals: [working()],
			handoffFails: { kind: 'Conflict', message: 'the earlier Codex session is busy' },
		});
		await queueCodex(page);
		await setStatus(page, 'waiting_input');
		const alert = page.getByRole('alert').filter({ hasText: 'Could not continue' });
		await alert.getByRole('button', { name: 'Dismiss' }).click();
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toHaveCount(0);

		await page.clock.fastForward(30_000);
		await page.waitForTimeout(300);
		expect(await calls(page, 'session_handoff')).toHaveLength(1);
	});

	test('@smoke a waiting hand-off can be cancelled', async ({ page }) => {
		await installMockBridge(page, { ...fixture(), liveTerminals: [working()] });
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		await page
			.getByTestId(`sidebar-sessions-${FOO_ID}`)
			.getByRole('link', { name: new RegExp(SESSION_TITLE) })
			.click({ button: 'right' });
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		const item = page.getByTestId(`continue-session-${SESSION_ID}-codex`);
		await expect(item).toHaveText('Cancel continue with Codex');
		await item.click();
		await expect(page.getByRole('img', { name: '→ Codex after this turn' })).toHaveCount(0);

		await setStatus(page, 'waiting_input');
		// Give a stray hand-off the time it would take to reach the bridge.
		await page.waitForTimeout(300);
		expect(await calls(page, 'session_handoff')).toHaveLength(0);
	});

	test('@smoke back to an earlier agent restarts its session with the delta', async ({ page }) => {
		const base = fixture();
		await installMockBridge(page, withEarlier(base, { resumed: true, delivered: false }));
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		await expect(page).toHaveURL(new RegExp(`/sessions/${EARLIER_ID}`));
		await page.getByTestId('sidebar-collapse').click();
		await expect(page.getByTestId(`sidebar-sessions-${FOO_ID}`).getByRole('link')).toHaveCount(2);
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBeGreaterThan(0);
		const opts = (await calls(page, 'terminal_spawn'))[0]?.args?.opts as {
			sessionId?: string;
			initialPrompt?: string;
		};
		expect(opts).toMatchObject({ sessionId: EARLIER_ID, initialPrompt: PROMPT });
		expect(await calls(page, 'set_session_worktree')).toHaveLength(0);
	});

	test('@smoke a delta Codex already queued only goes there', async ({ page }) => {
		const base = fixture();
		await installMockBridge(page, {
			...withEarlier(base, { resumed: true, delivered: true }),
			liveTerminals: [{ ...working(), id: 'live-2', sessionId: EARLIER_ID, agent: 'codex' }],
		});
		await openRowMenu(page);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await page.getByTestId(`continue-session-${SESSION_ID}-codex`).click();

		await expect(page).toHaveURL(new RegExp(`/sessions/${EARLIER_ID}`));
		await page.waitForTimeout(300);
		expect(await calls(page, 'terminal_spawn')).toHaveLength(0);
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

	test('@smoke an OpenCode session continues with Claude Code or Codex', async ({ page }) => {
		const base = fixture();
		const [session] = base.sessionsByProject?.[FOO_ID] ?? [];
		await installMockBridge(page, {
			...base,
			opencodeCli: base.codexCli,
			sessionsByProject: { [FOO_ID]: [{ ...session!, agent: 'opencode' }] },
		});
		await openRowMenu(page);
		// Its transcript is not a file (ADR-0118), but it can be read (ADR-0151).
		await expect(page.getByTestId(`copy-session-path-${SESSION_ID}`)).toHaveCount(0);
		await page.getByTestId(`continue-session-${SESSION_ID}`).click();
		await expect(page.getByTestId(`continue-session-${SESSION_ID}-claude`)).toBeVisible();
		await expect(page.getByTestId(`continue-session-${SESSION_ID}-codex`)).toBeVisible();
		await expect(page.getByTestId(`continue-session-${SESSION_ID}-opencode`)).toHaveCount(0);
	});
});
