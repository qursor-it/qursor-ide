import { expect, test } from '@playwright/test';
import { ALPHA_ID, fixtureTwoProjectsManySessions, installMockBridge } from './fixtures';

/**
 * Cross-agent delegates in the UI (specs/05-features.md F50): a live one is
 * shown under the session that delegated, and a finished one is disposable.
 */
const PARENT = 'alpha-session-1';
const CHILD = 'aaaaaaaa-0000-4000-8000-0000000000d1';

function fixture() {
	return {
		...fixtureTwoProjectsManySessions(),
		terminalSpawnId: 'pty-parent',
		opencodeCli: { installed: true, binaryPath: '/usr/local/bin/opencode', version: '1.18.30' },
		delegations: {
			active: [
				{
					id: CHILD,
					parentSessionId: PARENT,
					sessionId: CHILD,
					projectId: ALPHA_ID,
					agent: 'opencode' as const,
					prompt: 'Write the regression test',
					status: 'running' as const,
					createdAt: Date.now(),
				},
			],
			retired: [],
		},
	};
}

test('@smoke a live delegate hangs under its parent and leaves when it finishes', async ({
	page,
}) => {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);

	const footer = page.getByTestId('footer-delegates');
	const chip = footer.getByTestId(`footer-delegate-${CHILD}`);
	await expect(chip).toContainText('Write the regression test');
	await expect(chip.getByRole('img', { name: 'OpenCode' })).toBeVisible();
	await chip.click();
	await expect(page).toHaveURL(new RegExp(`sessions/${CHILD}$`));
	await expect(chip).toHaveAttribute('aria-current', 'page');
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);

	await page.getByTestId('sidebar-collapse').click();
	await page.getByRole('button', { name: 'Expand alpha' }).click();
	const nested = page.getByTestId(`sidebar-delegate-${CHILD}`);
	await expect(nested.getByRole('img', { name: 'OpenCode' })).toBeVisible();

	// Into the child: its origin strip leads back.
	await page.evaluate(() => {
		if (window.__LOCUS_TEST__) window.__LOCUS_TEST__.terminalSpawnId = 'pty-child';
	});
	await nested.click();
	await expect(page.getByTestId('delegation-origin-strip')).toContainText('delegated by');
	const tabs = page.getByTestId('session-tabs').getByRole('tab');
	await expect(tabs.filter({ hasText: 'Write the regression test' })).toHaveCount(0);
	await expect(page.getByTestId(`agent-tab-${CHILD}`)).toHaveAttribute('aria-pressed', 'true');

	// It finishes: Rust retires it, and every trace of it goes.
	await page.evaluate(
		({ child, parent, projectId }) => {
			const fx = window.__LOCUS_TEST__;
			if (fx)
				fx.delegations = { active: [], retired: [{ sessionId: child, parentSessionId: parent }] };
			window.__LOCUS_EMIT__?.('delegations:changed', { projectId });
		},
		{ child: CHILD, parent: PARENT, projectId: ALPHA_ID },
	);
	await expect(page).toHaveURL(new RegExp(`sessions/${PARENT}$`));
	await expect(tabs.filter({ hasText: 'Write the regression test' })).toHaveCount(0);
	await expect(page.getByTestId('footer-delegates')).toHaveCount(0);
	await expect(page.getByTestId(`sidebar-delegate-${CHILD}`)).toHaveCount(0);
});

const extra = (n: number, parent = PARENT, status: 'running' | 'pendingApproval' = 'running') => ({
	id: `aaaaaaaa-0000-4000-8000-00000000e${n}00`,
	parentSessionId: parent,
	sessionId: `aaaaaaaa-0000-4000-8000-00000000e${n}00`,
	projectId: ALPHA_ID,
	agent: 'opencode' as const,
	prompt: `Task ${n}`,
	status,
	createdAt: Date.now(),
});

test('@smoke a delegate awaiting approval is not a link', async ({ page }) => {
	const fx = fixture();
	const pending = extra(1, PARENT, 'pendingApproval');
	fx.delegations.active = [pending];
	await installMockBridge(page, fx);
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);
	const chip = page.getByTestId(`footer-delegate-${pending.id}`);
	await expect(chip).toHaveAttribute('title', /Awaiting your approval/);
	await expect(chip).toHaveAttribute('title', /answer in the approval dialog/);
	await expect(page.getByTestId('footer-delegates').getByRole('link')).toHaveCount(0);
});

test('@smoke the footer shows only the open parent delegates', async ({ page }) => {
	const fx = fixture();
	const foreign = extra(2, 'alpha-session-2');
	fx.delegations.active = [...fx.delegations.active, foreign];
	await installMockBridge(page, fx);
	await page.goto(`/#/projects/${ALPHA_ID}`);
	await expect(page.getByTestId('shell-footer')).toBeVisible();
	await expect(page.getByTestId('footer-delegates')).toHaveCount(0);
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);
	await expect(page.getByTestId(`footer-delegate-${CHILD}`)).toBeVisible();
	await expect(page.getByTestId(`footer-delegate-${foreign.id}`)).toHaveCount(0);
});

test('@smoke more than three delegates fold into +N', async ({ page }) => {
	const fx = fixture();
	const more = [extra(3), extra(4), extra(5)];
	fx.delegations.active = [...fx.delegations.active, ...more];
	await installMockBridge(page, fx);
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);
	const footer = page.getByTestId('footer-delegates');
	await expect(footer.getByRole('link')).toHaveCount(3);
	await footer.getByTestId('footer-delegates-more').click();
	await expect(footer.getByTestId('footer-delegates-more')).toHaveText('+1');
	await expect(page.getByRole('menuitem')).toHaveCount(1);
	await expect(page.getByRole('menuitem')).toContainText('Task 5');
});

test('@smoke the approval names the session that asked', async ({ page }) => {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${ALPHA_ID}`);
	await page.evaluate(
		({ projectId, parent }) =>
			window.__LOCUS_EMIT__?.('agent-session:start', {
				delegationId: 'bbbbbbbb-0000-4000-8000-0000000000d2',
				parentSessionId: parent,
				projectId,
				agent: 'opencode',
				cwd: '/workspace/alpha',
				prompt: 'Draft the changelog',
			}),
		{ projectId: ALPHA_ID, parent: PARENT },
	);
	const dialog = page.getByRole('dialog', { name: 'Delegate to OpenCode' });
	await expect(dialog).toContainText('Requested by Alpha only task');
});

test('@smoke closing a parent asks first and names the delegates that close with it', async ({
	page,
}) => {
	await installMockBridge(page, fixture());
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);
	await expect(page.locator('.xterm:visible')).toBeVisible();
	// Not working, so a plain session would close on the click.
	await page.evaluate(() =>
		window.__LOCUS_EMIT__?.('terminal:status', {
			id: 'pty-parent',
			status: 'waiting_input',
			lastActivity: Date.now(),
		}),
	);
	await page.getByRole('button', { name: 'Close session' }).click();
	const dialog = page.getByRole('dialog', { name: 'Close this session?' });
	await expect(dialog).toContainText('Its delegated session closes with it, first.');
	await dialog.getByRole('button', { name: 'Keep it running' }).click();
	await expect(dialog).toHaveCount(0);
});

test('@smoke agent map pairs each cell with its task and opens a live delegate', async ({
	page,
}) => {
	const fx = fixture();
	fx.delegations.active.push(extra(1, PARENT, 'pendingApproval'), extra(2));
	await installMockBridge(page, fx);
	await page.goto(`/#/projects/${ALPHA_ID}/sessions/${PARENT}`);
	await page.getByRole('button', { name: 'Agent activity' }).click();
	const map = page.getByRole('dialog', { name: 'Agent activity' });
	const cell = map.getByRole('button', { name: /Open Write the regression test/ });
	const row = map.getByRole('button', { name: /^OpenCode Write the regression test/ });
	await cell.hover();
	await expect(row).toHaveAttribute('data-highlighted', 'true');
	await map.getByRole('button', { name: /Open Task 2/ }).focus();
	await expect(cell).toHaveAttribute('data-highlighted', 'false');
	await expect(map.getByRole('button', { name: /Open Task 1/ })).toBeDisabled();
	await cell.click();
	await expect(page).toHaveURL(new RegExp(`sessions/${CHILD}$`));
	await expect(map).toHaveCount(0);
	await page.getByRole('button', { name: 'Agent activity' }).click();
	await map.getByRole('button', { name: /Open Main chat/ }).click();
	await expect(page).toHaveURL(new RegExp(`sessions/${PARENT}$`));
});
