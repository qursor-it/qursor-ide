import { type Page, expect, test } from '@playwright/test';
import {
	openProjects,
	chooseProject,
	ALPHA_ID,
	FOO_ID,
	ZULU_ID,
	fixtureOneProjectOneSession,
	fixtureTwoProjectsManySessions,
	installMockBridge,
} from './fixtures';

/**
 * Canvas mode (specs/05-features.md F44): the third rail entry, a canvas list per
 * project, the create dialog, the board, its autosave and what happens when the
 * file changes under it.
 *
 * The browser bridge has no disk: `create_canvas` writes into the fixture's
 * `files`, and the Rust side (slug, `create_new`, folder) has its own tests.
 */
const ROOT = '/home/alice/code/foo';
const PATH = `${ROOT}/canvas/idea.canvas`;
const AGENT_NODE = {
	id: 'g1',
	type: 'text',
	x: 400,
	y: 0,
	width: 160,
	height: 160,
	text: 'from agent',
	'x-kind': 'sticky',
	'x-author': 'agent',
};

/** A fixture with one canvas file already on the "disk". */
function fixtureWithCanvas(doc: object) {
	const fx = fixtureOneProjectOneSession();
	fx.canvasesByProject = {
		[FOO_ID]: [
			{
				projectId: FOO_ID,
				path: PATH,
				relPath: 'canvas/idea.canvas',
				slug: 'idea',
				title: 'Idea',
				modifiedMs: 1,
			},
		],
	};
	fx.files = {
		...fx.files,
		[PATH]: { path: PATH, contents: JSON.stringify(doc, null, 2), isBinary: false } as never,
	};
	return fx;
}
const disk = (page: Page) =>
	page.evaluate((p) => window.__LOCUS_TEST__?.files?.[p]?.contents ?? null, PATH);
/** Play the agent: change the file under the board, then let the watch fire. */
const agentWrites = (page: Page, doc: object | null, emit = true) =>
	page.evaluate(
		([p, text, fire]) => {
			const files = window.__LOCUS_TEST__?.files ?? {};
			if (text === null) delete files[p];
			else files[p] = { path: p, contents: text, isBinary: false } as never;
			if (fire) window.__LOCUS_EMIT__?.('canvas:changed', { path: p });
		},
		[PATH, doc === null ? null : JSON.stringify(doc, null, 2), emit] as const,
	);
async function openIdea(page: Page, doc: object = { title: 'Idea', nodes: [], edges: [] }) {
	await installMockBridge(page, fixtureWithCanvas(doc));
	await page.goto('/');
	await page.getByTestId('mode-canvas').click();
	await page.getByTestId('canvas-row').click();
	await expect(page.getByTestId('canvas-board')).toBeVisible();
}

test.describe('canvas mode', () => {
	test('@smoke the left sidebar stays shared across all modes with a board open', async ({
		page,
	}) => {
		await openIdea(page);
		const toggle = page.getByTestId('sidebar-collapse');
		const sidebar = page.getByTestId('sidebar');
		await expect(sidebar).toBeVisible();
		await toggle.click();
		for (const mode of ['sessions', 'git', 'servers', 'canvas']) {
			await page.getByTestId('mode-' + mode).click();
			await expect(toggle).toHaveAttribute('aria-expanded', 'false');
			await expect(sidebar).toBeHidden();
		}
		await page.getByTestId('mode-sessions').click();
		await toggle.click();
		for (const mode of ['servers', 'git', 'canvas', 'sessions']) {
			await page.getByTestId('mode-' + mode).click();
			await expect(toggle).toHaveAttribute('aria-expanded', 'true');
			await expect(sidebar).toBeVisible();
		}
	});
	test('@smoke creating a canvas lists it and opens its board', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await expect(page.getByTestId('canvas-mode-view')).toBeVisible();

		await page.getByTestId('new-canvas-top').click();
		await page.getByLabel('Canvas title').fill('Brainstorm MVP');
		await page.getByRole('button', { name: 'Create' }).click();

		await expect(page.getByTestId('canvas-row')).toHaveText('Brainstorm MVP');
		await expect(page.getByTestId('canvas-board')).toBeVisible();

		const saved = await page.evaluate(() =>
			Object.entries(window.__LOCUS_TEST__?.files ?? {}).find(([p]) => p.endsWith('.canvas')),
		);
		expect(saved?.[0]).toBe('/home/alice/code/foo/canvas/brainstorm-mvp.canvas');
		expect(saved?.[1].contents).toContain('"title": "Brainstorm MVP"');
	});

	test('@smoke projects without canvases are hidden', async ({ page }) => {
		const fx = fixtureTwoProjectsManySessions();
		fx.canvasesByProject = {
			[ALPHA_ID]: [
				{
					projectId: ALPHA_ID,
					path: '/home/alice/code/alpha/canvas/a.canvas',
					relPath: 'canvas/a.canvas',
					slug: 'a',
					title: 'A',
					modifiedMs: 1,
				},
			],
		};
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await expect(page.getByTestId('canvas-project')).toHaveCount(1);
		await expect(page.getByTestId('canvas-project')).toHaveAttribute('data-project', ALPHA_ID);
	});

	test('@smoke the top + creates a canvas in the chosen project', async ({ page }) => {
		const fx = fixtureTwoProjectsManySessions();
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('new-canvas-top').click();
		await page.getByRole('combobox', { name: 'Project' }).click();
		await page.getByRole('option', { name: 'alpha' }).click();
		await page.getByLabel('Canvas title').fill('Plan');
		await page.getByRole('button', { name: 'Create' }).click();
		await expect(page.getByTestId('canvas-row')).toHaveText('Plan');
		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.find((c) => c.name === 'create_canvas')?.args).toMatchObject({
			projectId: ALPHA_ID,
			title: 'Plan',
		});
	});

	test('@smoke the top + preselects the selected canvas project, else the active session project', async ({
		page,
	}) => {
		const fx = fixtureTwoProjectsManySessions();
		const entry = (projectId: string, root: string) => ({
			projectId,
			path: `${root}/canvas/a.canvas`,
			relPath: 'canvas/a.canvas',
			slug: 'a',
			title: 'A',
			modifiedMs: 1,
		});
		fx.canvasesByProject = {
			[ZULU_ID]: [entry(ZULU_ID, '/home/alice/code/zulu')],
			[ALPHA_ID]: [entry(ALPHA_ID, '/home/alice/code/alpha')],
		};
		await installMockBridge(page, fx);
		await page.goto('/');
		// (b) no canvas selected, a session of alpha in front.
		await openProjects(page);
		await page.getByRole('button', { name: 'Expand alpha' }).click();
		await page.getByRole('link', { name: /Alpha only task/ }).click();
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('new-canvas-top').click();
		await expect(page.getByRole('combobox', { name: 'Project' })).toHaveText('alpha');
		await page.getByRole('button', { name: 'Cancel' }).click();
		// (a) a canvas of zulu selected wins over the session.
		await page.locator(`[data-project="${ZULU_ID}"] [data-testid="canvas-row"]`).click();
		await page.getByTestId('new-canvas-top').click();
		await expect(page.getByRole('combobox', { name: 'Project' })).toHaveText('zulu');
	});

	test('@smoke empty state when no canvas exists', async ({ page }) => {
		await installMockBridge(page, fixtureOneProjectOneSession());
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await expect(page.getByText('No canvases yet. Create one in any project.')).toBeVisible();
		await expect(page.getByTestId('new-canvas-top')).toBeVisible();
		await expect(page.getByTestId('canvas-project')).toHaveCount(0);
	});

	test('@smoke an unreadable canvas shows an error card, not a board', async ({ page }) => {
		const fx = fixtureOneProjectOneSession();
		const path = '/home/alice/code/foo/canvas/broken.canvas';
		fx.canvasesByProject = {
			[FOO_ID]: [
				{
					projectId: FOO_ID,
					path,
					relPath: 'canvas/broken.canvas',
					slug: 'broken',
					title: 'broken',
					modifiedMs: 1,
				},
			],
		};
		fx.files = { ...fx.files, [path]: { path, contents: '{', isBinary: false } as never };
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('canvas-row').click();
		await expect(page.getByTestId('canvas-error')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Open as text' })).toBeVisible();
		await expect(page.getByTestId('canvas-board')).toHaveCount(0);
	});
	test('@smoke a sticky added with N autosaves into the file', async ({ page }) => {
		await openIdea(page);
		await page.keyboard.press('n');
		await page.locator('.react-flow__pane').click({ position: { x: 400, y: 250 } });
		await page.keyboard.type('hello');
		await expect(page.getByTestId('canvas-save-state')).toHaveText('Saved');
		const saved = JSON.parse((await disk(page)) ?? '{}');
		expect(saved.nodes).toHaveLength(1);
		expect(saved.nodes[0]).toMatchObject({ text: 'hello', 'x-kind': 'sticky' });
		expect(saved.title).toBe('Idea');
	});

	test('@smoke a node the agent wrote appears with the AGENT badge', async ({ page }) => {
		await openIdea(page);
		await agentWrites(page, { title: 'Idea', nodes: [AGENT_NODE], edges: [] });
		await expect(page.getByText('from agent')).toBeVisible();
		await expect(page.getByText('AGENT', { exact: true })).toBeVisible();
		await expect(page.getByTestId('canvas-conflict')).toHaveCount(0);
	});

	test('@smoke a coloured plain text node (no x-kind) is drawn as a card', async ({ page }) => {
		await openIdea(page);
		await agentWrites(page, {
			title: 'Idea',
			nodes: [
				{
					id: 'c1',
					type: 'text',
					x: 0,
					y: 0,
					width: 220,
					height: 120,
					color: '4',
					text: 'plain card',
				},
			],
			edges: [],
		});
		const card = page.getByTestId('canvas-text-card');
		await expect(card).toContainText('plain card');
		const bg = await card.evaluate((el) => getComputedStyle(el).backgroundColor);
		expect(bg).not.toBe('rgba(0, 0, 0, 0)');
		expect(await card.evaluate((el) => getComputedStyle(el).borderTopWidth)).toBe('1px');
	});

	test('@smoke card text renders as markdown, and links open outside the app', async ({ page }) => {
		await openIdea(page);
		await agentWrites(page, {
			title: 'Idea',
			nodes: [
				{
					id: 'm1',
					type: 'text',
					x: 0,
					y: 0,
					width: 260,
					height: 200,
					color: '5',
					text: '## Rischi\n- **config** per lega\n- [docs](https://example.com)',
				},
			],
			edges: [],
		});
		const md = page.getByTestId('canvas-md');
		await expect(md.locator('h2')).toHaveText('Rischi');
		await expect(md.locator('li strong')).toHaveText('config');
		await md.getByRole('link', { name: 'docs' }).click();
		await expect(page.getByTestId('canvas-board')).toBeVisible();
		const opened = await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === 'openExternally'),
		);
		expect(opened.at(-1)?.args).toMatchObject({ path: 'https://example.com' });
	});

	test('@smoke the board pans to an agent node written off-screen', async ({ page }) => {
		await openIdea(page, {
			title: 'Idea',
			nodes: [{ ...AGENT_NODE, x: 0, 'x-author': undefined }],
			edges: [],
		});
		await agentWrites(page, {
			title: 'Idea',
			nodes: [
				{ ...AGENT_NODE, x: 0, 'x-author': undefined },
				{ ...AGENT_NODE, id: 'g2', text: 'far away', x: 6000, y: 4000 },
			],
			edges: [],
		});
		const node = page.getByText('far away');
		const board = page.getByTestId('canvas-board');
		await expect
			.poll(async () => {
				const [n, b] = await Promise.all([node.boundingBox(), board.boundingBox()]);
				return (
					!!n &&
					!!b &&
					n.x < b.x + b.width &&
					n.x + n.width > b.x &&
					n.y < b.y + b.height &&
					n.y + n.height > b.y
				);
			})
			.toBe(true);
	});

	test('@smoke unknown fields survive an edit', async ({ page }) => {
		const note = {
			id: 'a',
			type: 'text',
			x: 0,
			y: 0,
			width: 160,
			height: 160,
			text: 'x',
			'x-foo': 7,
		};
		await openIdea(page, { title: 'Idea', meta: { k: 1 }, nodes: [note], edges: [] });
		await page.getByText('x', { exact: true }).dblclick();
		await page.keyboard.type('yz');
		await expect(page.getByTestId('canvas-save-state')).toHaveText('Saved');
		const saved = JSON.parse((await disk(page)) ?? '{}');
		expect(saved.meta).toEqual({ k: 1 });
		expect(saved.nodes[0]).toMatchObject({ 'x-foo': 7, text: 'xyz' });
	});

	test('@smoke an edit meeting an agent write shows the conflict banner, never merges', async ({
		page,
	}) => {
		await openIdea(page);
		// The agent writes between the board's last read and its save: no event yet.
		await agentWrites(page, { title: 'Idea', nodes: [AGENT_NODE], edges: [] }, false);
		await page.keyboard.press('n');
		await page.locator('.react-flow__pane').click({ position: { x: 400, y: 250 } });
		await page.keyboard.type('mine');
		await expect(page.getByTestId('canvas-conflict')).toBeVisible();
		// The write was refused: the agent's version is still what is on disk.
		expect(await disk(page)).toContain('from agent');
		expect(await disk(page)).not.toContain('mine');

		await page.getByRole('button', { name: 'Keep mine' }).click();
		await expect(page.getByTestId('canvas-conflict')).toHaveCount(0);
		await expect(page.getByTestId('canvas-save-state')).toHaveText('Saved');
		expect(await disk(page)).toContain('mine');
	});

	test('@smoke Reload drops local edits for the disk version', async ({ page }) => {
		await openIdea(page);
		await agentWrites(page, { title: 'Idea', nodes: [AGENT_NODE], edges: [] }, false);
		await page.keyboard.press('n');
		await page.locator('.react-flow__pane').click({ position: { x: 400, y: 250 } });
		await page.keyboard.type('mine');
		await page.getByRole('button', { name: 'Reload' }).click();
		await expect(page.getByTestId('canvas-conflict')).toHaveCount(0);
		await expect(page.getByText('from agent')).toBeVisible();
		await expect(page.getByText('mine')).toHaveCount(0);
	});

	test('@smoke a canvas deleted on disk shows a banner and is not recreated', async ({ page }) => {
		await openIdea(page, {
			title: 'Idea',
			nodes: [{ ...AGENT_NODE, 'x-author': undefined }],
			edges: [],
		});
		await agentWrites(page, null);
		await expect(page.getByTestId('canvas-deleted')).toBeVisible();
		await page.getByText('from agent').dblclick();
		await page.keyboard.type('!');
		await page.waitForTimeout(1200);
		expect(await disk(page)).toBeNull();
	});

	test('@smoke Ask the agent focuses the composer with the selection attached', async ({
		page,
	}) => {
		await openIdea(page, {
			title: 'Idea',
			nodes: [{ ...AGENT_NODE, 'x-author': undefined }],
			edges: [],
		});
		await page.getByText('from agent').click();
		await page.getByRole('button', { name: 'Ask the agent' }).click();
		await expect(page.getByTestId('canvas-composer')).toBeFocused();
		await expect(page.getByTestId('canvas-selection-chip')).toHaveText('◇ 1 node selected');
	});

	test('@smoke the first message starts a session, links it, and Sessions shows its origin', async ({
		page,
	}) => {
		const fx = fixtureWithCanvas({ title: 'Idea', nodes: [], edges: [] });
		fx.newSessionId = 'canvas-session-1';
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('canvas-row').click();
		await page.getByTestId('canvas-composer').fill('what is missing?');
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('canvas-agent-connected')).toBeVisible();
		// A freshly spawned session is working until it says otherwise.
		await expect(page.getByTestId('canvas-agent-working')).toContainText('Claude is working');
		await page.evaluate(() =>
			window.__LOCUS_EMIT__?.('terminal:status', {
				id: 'mock-terminal-id',
				status: 'waiting_input',
				lastActivity: Date.now(),
			}),
		);
		await expect(page.getByTestId('canvas-agent-working')).toHaveCount(0);
		await expect
			.poll(() =>
				page.evaluate(() =>
					(window.__LOCUS_TEST_CALLS__ ?? [])
						.filter((c) => c.name === 'terminal_write')
						.map((c) => (c.args as { data: string }).data)
						.join(''),
				),
			)
			.toContain('selected nodes: none');
		// The first message of a new session carries the canvas tool rules.
		expect(
			await page.evaluate(() =>
				(window.__LOCUS_TEST_CALLS__ ?? [])
					.filter((c) => c.name === 'terminal_write')
					.map((c) => (c.args as { data: string }).data)
					.join(''),
			),
		).toContain('canvasPatch');
		expect(
			await page.evaluate(
				(k) => window.__LOCUS_TEST__?.canvasSessions?.[k],
				`${FOO_ID}|canvas/idea.canvas`,
			),
		).toBe('canvas-session-1');

		await page.getByTestId('mode-sessions').click();
		await page.getByRole('tab', { name: /canvas-s/ }).click();
		await expect(page.getByTestId('canvas-origin-strip')).toContainText('Idea');
		await page.getByRole('button', { name: 'Open canvas' }).click();
		await expect(page.getByTestId('canvas-board')).toBeVisible();
	});

	test('@smoke the agent picker starts a Codex session for the canvas', async ({ page }) => {
		const fx = fixtureWithCanvas({ title: 'Idea', nodes: [], edges: [] });
		fx.newSessionId = 'canvas-session-codex';
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('canvas-row').click();
		await page.getByTestId('canvas-agent-codex').click();
		await expect(page.getByTestId('canvas-agent-panel')).toContainText('new Codex session');
		await page.getByTestId('canvas-composer').fill('ideas?');
		await page.keyboard.press('Enter');
		await expect(page.getByTestId('canvas-agent-connected')).toBeVisible();
		const calls = await page.evaluate(() => window.__LOCUS_TEST_CALLS__ ?? []);
		expect(calls.find((c) => c.name === 'start_session')?.args).toMatchObject({ agent: 'codex' });
		expect(calls.find((c) => c.name === 'terminal_spawn')?.args).toMatchObject({
			opts: { agent: 'codex' },
		});
	});

	test('@smoke a session already running can be linked, and changed later', async ({ page }) => {
		const fx = fixtureWithCanvas({ title: 'Idea', nodes: [], edges: [] });
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('canvas-row').click();
		await page.getByTestId('canvas-link-session').click();
		await page.getByRole('option', { name: /Refactor the auth middleware/ }).click();
		await expect(page.getByTestId('canvas-agent-connected')).toBeVisible();
		expect(
			await page.evaluate(
				(k) => window.__LOCUS_TEST__?.canvasSessions?.[k],
				`${FOO_ID}|canvas/idea.canvas`,
			),
		).toBe('session-uuid-001');
		// The linked session is told about the canvas once, without a composer message.
		await expect
			.poll(() =>
				page.evaluate(() =>
					(window.__LOCUS_TEST_CALLS__ ?? [])
						.filter((c) => c.name === 'terminal_write')
						.map((c) => (c.args as { data: string }).data)
						.join(''),
				),
			)
			.toContain('shared whiteboard');
		await page.getByTestId('canvas-change-session').click();
		await expect(page.getByTestId('canvas-agent-codex')).toBeVisible();
		await page.getByRole('button', { name: 'Keep the current session' }).click();
		await expect(page.getByTestId('canvas-change-session')).toBeVisible();
	});

	test('@smoke a resumed linked session is briefed on the canvas tools once per run', async ({
		page,
	}) => {
		const fx = fixtureWithCanvas({ title: 'Idea', nodes: [], edges: [] });
		fx.canvasSessions = { [`${FOO_ID}|canvas/idea.canvas`]: 'session-uuid-001' };
		await installMockBridge(page, fx);
		await page.goto('/');
		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('canvas-row').click();
		const written = () =>
			page.evaluate(() =>
				(window.__LOCUS_TEST_CALLS__ ?? [])
					.filter((c) => c.name === 'terminal_write')
					.map((c) => (c.args as { data: string }).data)
					.join(''),
			);
		await expect.poll(written).toContain('canvasOutline');
		await page.getByTestId('mode-sessions').click();
		await page.getByTestId('mode-canvas').click();
		await expect(page.getByTestId('canvas-agent-connected')).toBeVisible();
		expect((await written()).split('Reply with one short line').length - 1).toBe(1);
	});

	test('@smoke the session terminal is re-adopted when Sessions comes back from Canvas', async ({
		page,
	}) => {
		const fx = fixtureWithCanvas({ title: 'Idea', nodes: [], edges: [] });
		fx.canvasSessions = { [`${FOO_ID}|canvas/idea.canvas`]: 'session-uuid-001' };
		await installMockBridge(page, fx);
		await page.goto('/');
		await openProjects(page);
		await page.getByRole('button', { name: 'Expand foo' }).click();
		await page.getByRole('link', { name: /Refactor the auth middleware/ }).click();
		await expect(page.locator('.xterm:visible')).toBeVisible();

		await page.getByTestId('mode-canvas').click();
		await page.getByTestId('canvas-row').click();
		await expect(page.getByTestId('canvas-agent-panel').locator('.xterm:visible')).toBeVisible();

		await page.getByTestId('mode-sessions').click();
		await expect(page.getByTestId('canvas-agent-panel')).toHaveCount(0);
		await expect(page.locator('.xterm:visible')).toBeVisible();
		await expect(page.locator('.xterm:visible')).toHaveCount(1);
	});

	test('@smoke the top bar lists the open canvases in Canvas mode', async ({ page }) => {
		await openIdea(page);
		await page.getByTestId('new-canvas-top').click();
		await page.getByLabel('Canvas title').fill('Second');
		await page.getByRole('button', { name: 'Create' }).click();

		await expect(page.getByTestId('session-tabs')).toBeHidden();
		const tabs = page.getByTestId('canvas-tab');
		await expect(tabs).toHaveText(['Idea', 'Second']);
		await expect(page.getByTestId('canvas-title')).toHaveText('Second');

		await tabs.nth(0).click();
		await expect(page.getByTestId('canvas-title')).toHaveText('Idea');

		await page.getByRole('button', { name: 'Close canvas tab Idea' }).click();
		await expect(tabs).toHaveText(['Second']);
		await expect(page.getByTestId('canvas-title')).toHaveText('Second');

		await page.getByTestId('mode-sessions').click();
		await chooseProject(page, 'foo');
		await page.getByText('Refactor the auth middleware').click();
		await expect(page.getByTestId('session-tabs')).toBeVisible();
		await expect(page.getByTestId('canvas-tabs')).toHaveCount(0);
	});

	test('@smoke a coloured frame is tinted, and Fit to content wraps its children', async ({
		page,
	}) => {
		await openIdea(page, {
			title: 'Idea',
			nodes: [
				{ id: 'f', type: 'group', x: 0, y: 0, width: 400, height: 300, label: 'F', color: '5' },
				{ ...AGENT_NODE, id: 'k', x: 100, y: 100, 'x-author': undefined },
			],
			edges: [],
		});
		const frame = page.getByTestId('canvas-frame');
		expect(await frame.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(
			'rgba(0, 0, 0, 0)',
		);
		await frame.click({ position: { x: 10, y: 10 } });
		await page.getByRole('button', { name: 'Fit to content' }).click();
		await expect(page.getByTestId('canvas-save-state')).toHaveText('Saved');
		const saved = JSON.parse((await disk(page)) ?? '{}');
		const byId = (id: string) => saved.nodes.find((n: { id: string }) => n.id === id);
		expect(byId('f')).toMatchObject({ x: 76, y: 76, width: 208, height: 208 });
		expect(byId('k')).toMatchObject({ x: 100, y: 100 });
	});
});
