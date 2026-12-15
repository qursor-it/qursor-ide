/**
 * F45, ADR-0107 — the Server mode: the address book beside the rail, one tab per
 * SSH session in the top bar, and the host key as a decision only the human
 * makes. The SSH engine itself is the Rust suite's (a real sshd on loopback);
 * this lane holds the surface's rules.
 */
import { expect, test } from '@playwright/test';
import {
	openProjects,
	ALPHA_ID,
	fixtureOneProjectOneSession,
	fixtureTwoProjectsManySessions,
	installMockBridge,
	type TestFixture,
	ZULU_ID,
} from './fixtures';

type ServerBook = NonNullable<TestFixture['serverBook']>;
type Server = ServerBook['servers'][number];

function server(over: Partial<Server>): Server {
	return {
		id: 's1',
		name: 'web01',
		host: 'web01.example.com',
		port: 22,
		username: 'deploy',
		startDir: '/var/www',
		folderId: 'f1',
		environment: 'dev',
		agentPolicy: 'free',
		auth: 'agent',
		keyPath: null,
		persistent: false,
		coreHost: false,
		hasPassword: false,
		hasPrivateKey: false,
		hasPassphrase: false,
		connected: false,
		source: { kind: 'local' },
		...over,
	};
}

const book: ServerBook = {
	folders: [{ id: 'f1', name: 'Clients', projectId: null }],
	servers: [
		server({}),
		server({
			id: 's2',
			name: 'db01',
			host: 'db01.example.com',
			environment: 'prod',
			agentPolicy: 'confirm',
		}),
	],
	problems: [],
};

test.describe('servers', () => {
	test('@smoke the Servers mode lists the address book and marks production', async ({ page }) => {
		await installMockBridge(page, { serverBook: book });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const list = page.getByTestId('server-book');
		await expect(list.getByText('Clients')).toBeVisible();
		await expect(page.getByTestId('server-row-web01')).toBeVisible();
		await expect(page.getByTestId('server-row-db01').getByTestId('prod-badge')).toBeVisible();
		await expect(page.getByTestId('server-row-web01').getByTestId('prod-badge')).toHaveCount(0);
		await page.getByTestId('server-row-web01').click({ button: 'right' });
		await expect(page.getByRole('menuitem', { name: 'Open SSH session' })).toBeVisible();
		await expect(page.getByTestId('server-tab')).toHaveCount(0);
	});

	test('@smoke each open is its own SSH session tab, numbered per server', async ({ page }) => {
		await installMockBridge(page, { serverBook: book });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await page.getByTestId('server-row-web01').dblclick();
		const tabs = page.getByTestId('server-tab');
		await expect(tabs).toHaveCount(2);
		await expect(tabs.nth(0)).toContainText('web01 · 1');
		await expect(tabs.nth(1)).toContainText('web01 · 2');
		await expect(page.getByTestId('server-terminal')).toBeVisible();
		await tabs.nth(1).getByRole('button', { name: 'Close web01' }).click();
		await expect(tabs).toHaveCount(1);
		await expect(tabs.nth(0)).toContainText('web01');
	});

	test('@smoke an unknown host key waits for the human, and is sent only once trusted', async ({
		page,
	}) => {
		await installMockBridge(page, { serverBook: book, serverHostKey: 'SHA256:abc123' });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		const dialog = page.getByTestId('host-key-dialog');
		await expect(dialog).toContainText('SHA256:abc123');
		await dialog.getByTestId('trust-host-key').click();
		await expect(dialog).toHaveCount(0);
		const calls = await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === 'server_open_shell'),
		);
		expect(calls.map((c) => (c.args as { acceptFingerprint?: string }).acceptFingerprint)).toEqual([
			undefined,
			'SHA256:abc123',
		]);
	});

	test('@smoke the server form never sends an untouched secret', async ({ page }) => {
		await installMockBridge(page, { serverBook: book });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('new-server').click();
		const d = page.getByTestId('server-dialog');
		await d.getByLabel('Name').fill('staging');
		await d.getByPlaceholder('web01.example.com').fill('staging.example.com');
		await d.getByLabel('User').fill('ops');
		await d.getByTestId('server-save').click();
		await expect(d).toHaveCount(0);
		const saved = await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).find((c) => c.name === 'save_server'),
		);
		const input = (saved?.args as { input: Record<string, unknown> }).input;
		expect(input).toMatchObject({ name: 'staging', host: 'staging.example.com', username: 'ops' });
		expect(input.home).toBe('');
		expect(input).not.toHaveProperty('password');
		expect(input).not.toHaveProperty('privateKey');
	});

	test('@smoke an agent session can share the SSH terminal or open its own tab', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: book,
			claudeCli: { installed: true, binaryPath: '/usr/local/bin/claude', version: '2.1.0' },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await expect(page.getByTestId('server-terminal')).toBeVisible();

		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-claude-shared').click();
		await expect(page.getByTestId('agent-pane')).toBeVisible();
		await expect(page.getByTestId('tab-agent')).toHaveCount(1);
		const calls = async (name: string) =>
			page.evaluate((n) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === n), name);
		await expect.poll(async () => (await calls('agent_link_terminal')).length).toBe(1);
		const [link] = await calls('agent_link_terminal');
		expect(link.args).toMatchObject({ mode: 'shared' });

		// Its own SSH session: a second tab, the agent's, not a tab for the agent.
		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-detach').click();
		await expect(page.getByTestId('agent-pane')).toHaveCount(0);
		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-claude-own').click();
		const tabs = page.getByTestId('server-tab');
		await expect(tabs).toHaveCount(2);
		await expect(tabs.nth(1).getByTestId('tab-agent')).toContainText("Claude Code's");
		await expect.poll(async () => (await calls('agent_link_terminal')).length).toBe(2);
		const own = (await calls('agent_link_terminal'))[1];
		expect(own.args).toMatchObject({ mode: 'own' });
	});

	test('@smoke a terminal can be lent to an open session, from either side', async ({ page }) => {
		await installMockBridge(page, {
			...fixtureOneProjectOneSession(),
			serverBook: book,
			claudeCli: { installed: true, binaryPath: '/usr/local/bin/claude', version: '2.1.0' },
		});
		await page.goto('/');
		await openProjects(page);
		await page.getByRole('button', { name: 'Expand foo' }).click();
		await page.getByRole('link', { name: /Refactor the auth middleware/ }).click();
		await expect(page.locator('.xterm:visible')).toBeVisible();
		const calls = async (name: string) =>
			page.evaluate((n) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === n), name);

		// From the SSH tab: borrowed, so no second view of the session's PTY.
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await expect(page.getByTestId('server-terminal')).toBeVisible();
		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-lend-session-uuid-001').click();
		await expect.poll(async () => (await calls('agent_link_terminal')).length).toBe(1);
		expect((await calls('agent_link_terminal'))[0].args).toMatchObject({
			sessionId: 'session-uuid-001',
			mode: 'shared',
		});
		await expect(page.getByTestId('agent-pane')).toHaveCount(0);
		await page.getByTestId('agent-menu').click();
		await expect(page.getByText('Lent to Refactor the auth middleware')).toBeVisible();
		await page.getByTestId('agent-detach').click();
		await expect.poll(async () => (await calls('agent_unlink_terminal')).length).toBe(1);

		// From the session's header.
		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-lend-session-uuid-001').click();
		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-goto-session').click();
		await page.getByTestId('agent-menu').waitFor({ state: 'detached' });
		await page.getByRole('button', { name: 'Connect server', exact: true }).click();
		await page.getByRole('menuitem', { name: /Take back/ }).click();
		await expect.poll(async () => (await calls('agent_unlink_terminal')).length).toBe(2);
		await page.getByRole('button', { name: 'Connect server', exact: true }).click();
		await page.locator('[data-testid^="lend-tab-"]').click();
		await expect.poll(async () => (await calls('agent_link_terminal')).length).toBe(3);
	});

	test('@smoke an agent command on a confirm server waits for the human in a banner', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: book,
			claudeCli: { installed: true, binaryPath: '/usr/local/bin/claude', version: '2.1.0' },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-db01').dblclick();
		await page.getByTestId('agent-menu').click();
		await page.getByTestId('agent-claude-shared').click();
		const linkCall = async () =>
			page.evaluate(() =>
				(window.__LOCUS_TEST_CALLS__ ?? []).find((c) => c.name === 'agent_link_terminal'),
			);
		await expect.poll(async () => !!(await linkCall())).toBe(true);
		const terminalId = ((await linkCall())?.args as { terminalId: string }).terminalId;
		await page.evaluate((tid) => {
			window.__LOCUS_EMIT__?.('agent-terminal:confirm', {
				id: 'c1',
				serverId: 's2',
				serverName: 'db01',
				terminalId: tid,
				sessionId: 'x',
				command: 'sudo journalctl --vacuum-time=14d',
				keys: false,
				editable: true,
				production: true,
			});
		}, terminalId);
		const banner = page.getByTestId('confirm-banner');
		await expect(banner).toContainText('sudo journalctl --vacuum-time=14d');
		await expect(banner).toContainText('production');
		await expect(page.getByTestId('mode-servers-count')).toHaveText('1');
		await banner.getByTestId('confirm-run').click();
		await expect(banner).toHaveCount(0);
		const answer = await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).find((c) => c.name === 'agent_terminal_answer'),
		);
		expect(answer?.args).toMatchObject({ id: 'c1', run: true });
	});

	test('@smoke the Files panel browses the server and asks before deleting', async ({ page }) => {
		await installMockBridge(page, {
			serverBook: book,
			savePick: '/home/me/Downloads/app.conf',
			remoteDirs: {
				'/var/www': {
					path: '/var/www',
					entries: [
						{ name: 'shop', isDir: true, isSymlink: false, size: 0, mtime: null },
						{ name: 'app.conf', isDir: false, isSymlink: false, size: 2048, mtime: null },
					],
					truncated: false,
				},
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await page.getByTestId('toggle-files').click();
		const panel = page.getByTestId('sftp-panel');
		await expect(panel.getByTestId('sftp-shop')).toBeVisible();
		await expect(panel.getByTestId('sftp-app.conf')).toContainText('2.0 KB');

		await panel.getByTestId('sftp-app.conf').dblclick();
		const calls = async (name: string) =>
			page.evaluate((n) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === n), name);
		await expect.poll(async () => (await calls('sftp_download')).length).toBe(1);
		expect((await calls('sftp_download'))[0].args).toMatchObject({
			remote: '/var/www/app.conf',
			local: '/home/me/Downloads/app.conf',
		});

		await panel.getByTestId('sftp-app.conf').hover();
		await panel.getByRole('button', { name: 'app.conf actions', exact: true }).click();
		await page.getByRole('menuitem', { name: 'Delete…' }).click();
		expect(await calls('sftp_remove')).toHaveLength(0);
		await page.getByRole('button', { name: 'Delete', exact: true }).click();
		await expect.poll(async () => (await calls('sftp_remove')).length).toBe(1);
		expect((await calls('sftp_remove'))[0].args).toMatchObject({
			path: '/var/www/app.conf',
			isDir: false,
		});
	});

	test('@smoke a tunnel is a switch, and a new one is saved for its server', async ({ page }) => {
		await installMockBridge(page, {
			serverBook: book,
			tunnels: [
				{
					id: 't1',
					serverId: 's1',
					label: 'Postgres',
					localPort: 5433,
					destHost: 'localhost',
					destPort: 5432,
					running: false,
				},
			],
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await page.getByTestId('tunnels-menu').click();
		await expect(page.getByTestId('tunnel-row')).toContainText('localhost:5433 → localhost:5432');
		await page.getByRole('switch', { name: /localhost:5433/ }).click();
		const calls = async (name: string) =>
			page.evaluate((n) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === n), name);
		await expect.poll(async () => (await calls('tunnel_start')).length).toBe(1);
		expect((await calls('tunnel_start'))[0].args).toMatchObject({ id: 't1' });

		await page.keyboard.press('Escape');
		await page.getByTestId('tunnels-menu').click();
		await page.getByRole('menuitem', { name: 'Add tunnel…' }).click();
		const d = page.getByTestId('tunnel-dialog');
		await d.getByLabel('Local port').fill('8081');
		await d.getByLabel('Destination port').fill('80');
		await d.getByTestId('tunnel-save').click();
		await expect.poll(async () => (await calls('save_tunnel')).length).toBe(1);
		expect((await calls('save_tunnel'))[0].args).toMatchObject({
			tunnel: { serverId: 's1', localPort: 8081, destHost: 'localhost', destPort: 80 },
		});
	});

	test('@smoke closing a persistent tab ends its tmux session; an ordinary tab does not ask', async ({
		page,
	}) => {
		const persistentBook: ServerBook = {
			folders: book.folders,
			servers: [server({ persistent: true }), book.servers[1]],
			problems: [],
		};
		await installMockBridge(page, { serverBook: persistentBook });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await page.getByTestId('server-row-db01').dblclick();
		const tabs = page.getByTestId('server-tab');
		await expect(tabs).toHaveCount(2);
		await tabs.nth(1).getByRole('button', { name: 'Close db01' }).click();
		await tabs.nth(0).getByRole('button', { name: 'Close web01' }).click();
		await expect(tabs).toHaveCount(0);
		const ends = await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === 'server_end_tab'),
		);
		expect(ends).toHaveLength(1);
		expect(ends[0].args).toMatchObject({ serverId: 's1' });
	});

	// Two projects: zulu holds server files, alpha holds none.
	const projects = fixtureTwoProjectsManySessions();
	const inZulu = (over: Partial<Server>) =>
		server({
			folderId: null,
			source: {
				kind: 'project',
				projectId: ZULU_ID,
				relPath: `servers/${over.name}.server`,
				sha256: `sha-${over.name}`,
			},
			...over,
		});
	const calls = (page: import('@playwright/test').Page, name: string) =>
		page.evaluate((n) => (window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === n), name);

	test('@smoke project servers appear under their project', async ({ page }) => {
		await installMockBridge(page, {
			...projects,
			serverBook: {
				folders: [],
				servers: [server({ folderId: null }), inZulu({ id: 's9', name: 'shared01' })],
				problems: [],
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const sections = page.getByTestId('server-section');
		await expect(sections).toHaveCount(2);
		await expect(sections.nth(0)).toContainText('This computer');
		await expect(sections.nth(1)).toContainText('zulu');
		await expect(sections.nth(1).getByTestId('server-row-shared01')).toBeVisible();
		await expect(sections.nth(0).getByTestId('server-row-web01')).toBeVisible();
	});

	test('@smoke a project with no server files is not listed', async ({ page }) => {
		await installMockBridge(page, {
			...projects,
			serverBook: { folders: [], servers: [inZulu({ id: 's9', name: 'shared01' })], problems: [] },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await expect(page.getByTestId('server-section').filter({ hasText: 'zulu' })).toHaveCount(1);
		await expect(page.getByTestId('server-section').filter({ hasText: 'alpha' })).toHaveCount(0);
	});

	test('@smoke a duplicate offers to become a separate server', async ({ page }) => {
		await installMockBridge(page, {
			...projects,
			serverBook: {
				folders: [],
				servers: [],
				problems: [
					{
						projectId: ZULU_ID,
						relPath: 'servers/copy.server',
						kind: 'duplicate',
						message: 'same id',
					},
				],
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const row = page.getByTestId('server-problem-copy.server');
		await expect(row).toHaveAttribute('title', 'same id');
		await row.getByText('copy.server').dblclick();
		await row.getByRole('button', { name: 'Make it a separate server' }).click();
		await expect.poll(async () => (await calls(page, 'fix_server_file')).length).toBe(1);
		expect((await calls(page, 'fix_server_file'))[0].args).toEqual({
			projectId: ZULU_ID,
			relPath: 'servers/copy.server',
		});
		expect(await calls(page, 'server_open_shell')).toHaveLength(0);
	});

	test('@smoke a broken file shows its error and has no action', async ({ page }) => {
		await installMockBridge(page, {
			...projects,
			serverBook: {
				folders: [],
				servers: [],
				problems: [
					{
						projectId: ZULU_ID,
						relPath: 'servers/bad.server',
						kind: 'broken',
						message: 'bad toml',
					},
				],
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const row = page.getByTestId('server-problem-bad.server');
		await expect(row).toHaveAttribute('title', 'bad toml');
		await expect(row.getByRole('button')).toHaveCount(0);
	});

	test('@smoke save in a project sends home', async ({ page }) => {
		await installMockBridge(page, { ...projects, serverBook: book });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('new-server').click();
		const d = page.getByTestId('server-dialog');
		await d.getByTestId('server-home').click();
		await page.getByRole('option', { name: 'alpha' }).click();
		await d.getByLabel('Name').fill('shared');
		await d.getByPlaceholder('web01.example.com').fill('h.example.com');
		await d.getByLabel('User').fill('ops');
		await d.getByTestId('server-save').click();
		await expect(d).toHaveCount(0);
		const input = ((await calls(page, 'save_server'))[0].args as { input: { home: unknown } })
			.input;
		expect(input.home).toBe(ALPHA_ID);
	});

	test('@smoke editing a project server sends the file it was read from', async ({ page }) => {
		await installMockBridge(page, {
			...projects,
			serverBook: { folders: [], servers: [inZulu({ id: 's9', name: 'shared01' })], problems: [] },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const row = page.getByTestId('server-row-shared01');
		await row.hover();
		await row.getByRole('button', { name: 'shared01 actions' }).click();
		await page.getByRole('menuitem', { name: 'Edit…' }).click();
		const d = page.getByTestId('server-dialog');
		await d.getByLabel('Name').fill('renamed');
		await d.getByTestId('server-save').click();
		await expect(d).toHaveCount(0);
		const input = ((await calls(page, 'save_server'))[0].args as { input: { baseSha: unknown } })
			.input;
		expect(input.baseSha).toBe('sha-shared01');
	});

	test('@smoke a folder can be made inside a project section', async ({ page }) => {
		await installMockBridge(page, {
			...projects,
			serverBook: { folders: [], servers: [inZulu({ id: 's9', name: 'shared01' })], problems: [] },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByRole('button', { name: 'New folder in zulu' }).click();
		await page.getByPlaceholder('Folder name').fill('prod');
		await page.keyboard.press('Enter');
		await expect.poll(async () => (await calls(page, 'create_server_folder')).length).toBe(1);
		expect((await calls(page, 'create_server_folder'))[0].args).toEqual({
			name: 'prod',
			projectId: ZULU_ID,
		});
	});

	test('@smoke after a restart the tabs come back disconnected, and log in only on Reconnect', async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const tab = { key: 'ssh:t1', serverId: 's1', terminalId: null, dead: false, agent: null };
			localStorage.setItem(
				'locus.servers',
				JSON.stringify({ state: { tabs: [tab], active: 'ssh:t1', collapsed: [] }, version: 0 }),
			);
		});
		await installMockBridge(page, { serverBook: book });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await expect(page.getByText('Not connected since Locus was restarted.')).toBeVisible();
		const opens = () =>
			page.evaluate(
				() =>
					(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) => c.name === 'server_open_shell').length,
			);
		expect(await opens()).toBe(0);

		await page.getByTestId('server-reconnect').click();
		await expect(page.getByTestId('server-terminal')).toBeVisible();
		await expect.poll(opens).toBe(1);
	});

	test('@smoke a server dragged onto a folder moves there, and the menu does the same', async ({
		page,
	}) => {
		const twoFolders: ServerBook = {
			...book,
			folders: [...book.folders, { id: 'f2', name: 'Infra', projectId: null }],
		};
		await installMockBridge(page, { serverBook: twoFolders });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const saves = () =>
			page.evaluate(() =>
				(window.__LOCUS_TEST_CALLS__ ?? [])
					.filter((c) => c.name === 'save_server')
					.map((c) => c.args as { input: Record<string, unknown> }),
			);

		const from = await page.getByTestId('server-row-web01').boundingBox();
		const to = await page.getByTestId('server-drop-folder:f2').boundingBox();
		if (!from || !to) throw new Error('no box');
		await page.mouse.move(from.x + 20, from.y + from.height / 2);
		await page.mouse.down();
		// dnd-kit reads `over` a move behind: aim twice, a pixel apart.
		await page.mouse.move(to.x + 30, to.y + 10, { steps: 8 });
		await page.mouse.move(to.x + 31, to.y + 10);
		await expect(page.getByTestId('drag-chip')).toHaveText('web01');
		await page.mouse.up();
		await expect.poll(async () => (await saves()).length).toBe(1);
		const [{ input }] = await saves();
		expect(input).toMatchObject({ id: 's1', folderId: 'f2', name: 'web01' });
		expect(input).not.toHaveProperty('password');

		await page.getByTestId('server-row-db01').hover();
		await page.getByRole('button', { name: 'db01 actions', exact: true }).click();
		await page.getByTestId('server-move').click();
		await page.getByRole('menuitem', { name: 'No folder' }).click();
		await expect.poll(async () => (await saves()).length).toBe(2);
		expect((await saves())[1].input).toMatchObject({ id: 's2', folderId: null });
	});
	// F51: a server whose tabs run on its own locus-core.
	const hostBook: ServerBook = {
		folders: book.folders,
		servers: [server({ coreHost: true }), book.servers[1]],
		problems: [],
	};

	test('@smoke the form marks a server as a host, which turns tmux off', async ({ page }) => {
		await installMockBridge(page, { serverBook: book });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('new-server').click();
		const d = page.getByTestId('server-dialog');
		await d.getByLabel('Name').fill('box');
		await d.getByPlaceholder('web01.example.com').fill('box.example.com');
		await d.getByLabel('User').fill('ops');
		await d.getByTestId('server-persistent').click();
		await d.getByTestId('server-core-host').click();
		await expect(d.getByTestId('server-persistent')).toBeDisabled();
		await d.getByTestId('server-save').click();
		await expect(d).toHaveCount(0);
		const [saved] = await calls(page, 'save_server');
		expect((saved.args as { input: Record<string, unknown> }).input).toMatchObject({
			coreHost: true,
			persistent: false,
		});
	});

	test('@smoke a host opens its tabs on its core; the menu still offers SSH', async ({ page }) => {
		await installMockBridge(page, { serverBook: hostBook });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		const row = page.getByTestId('server-row-web01');
		await expect(row.getByTestId('core-badge')).toBeVisible();
		await expect(page.getByTestId('server-row-db01').getByTestId('core-badge')).toHaveCount(0);
		await row.dblclick();
		const tabs = page.getByTestId('server-tab');
		await expect(tabs.nth(0).getByTestId('core-mark')).toBeVisible();
		await expect(page.getByTestId('server-terminal')).toBeVisible();
		await expect.poll(async () => (await calls(page, 'shell_spawn')).length).toBe(1);
		const [spawn] = await calls(page, 'shell_spawn');
		expect(spawn.args).toMatchObject({ hostId: 's1', opts: { cwd: '/var/www' } });
		expect(await calls(page, 'server_open_shell')).toHaveLength(0);

		await row.hover();
		await row.getByRole('button', { name: 'web01 actions' }).click();
		await page.getByRole('menuitem', { name: 'New SSH tab' }).click();
		await expect(tabs).toHaveCount(2);
		await expect(tabs.nth(1).getByTestId('core-mark')).toHaveCount(0);
		await expect.poll(async () => (await calls(page, 'server_open_shell')).length).toBe(1);
		await expect(page.getByTestId('live-server')).toContainText('1 SSH tab · 1 core tab');

		await tabs.nth(0).getByRole('button', { name: 'Close web01' }).click();
		await expect.poll(async () => (await calls(page, 'terminal_kill')).length).toBe(1);
		const [kill] = await calls(page, 'terminal_kill');
		expect(kill.args).toMatchObject({ hostId: 's1' });
	});

	test('@smoke a core tab closed while not connected ends its shell on the next connection', async ({
		page,
	}) => {
		await page.addInitScript(() => {
			const tab = { key: 'ssh:old', serverId: 's1', terminalId: null, dead: false, via: 'core' };
			localStorage.setItem(
				'locus.servers',
				JSON.stringify({ state: { tabs: [tab], active: 'ssh:old', collapsed: [] }, version: 0 }),
			);
		});
		const shell = {
			id: 'host-shell',
			sessionId: null,
			projectId: 'host:s1',
			status: 'running',
			lastActivity: 0,
			kind: 'shell',
			clientKey: 'ssh:old',
			cwd: '/var/www',
		};
		await installMockBridge(page, { serverBook: hostBook, liveTerminals: [shell] });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await expect(page.getByText('Not connected since Locus was restarted.')).toBeVisible();
		// Closing does not log in to end it: that is the human's act (F45).
		await page.getByRole('button', { name: 'Close web01' }).click();
		await expect(page.getByTestId('server-tab')).toHaveCount(0);
		const pending = () =>
			page.evaluate(
				() => JSON.parse(localStorage.getItem('locus.servers') ?? '{}').state?.pendingKills,
			);
		await expect.poll(pending).toEqual([{ serverId: 's1', key: 'ssh:old' }]);
		expect(await calls(page, 'terminal_kill')).toHaveLength(0);

		await page.getByTestId('server-row-web01').dblclick();
		await expect.poll(async () => (await calls(page, 'terminal_kill')).length).toBe(1);
		const [kill] = await calls(page, 'terminal_kill');
		expect(kill.args).toMatchObject({ hostId: 's1', id: 'host-shell' });
		await expect.poll(pending).toEqual([]);
	});

	test('@smoke a host with no core says how to install it, and offers SSH', async ({ page }) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			coreHosts: {
				s1: { state: 'failed', kind: 'NotFound', error: 'no core runs on web01' },
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		const card = page.getByTestId('server-mode');
		await expect(card.getByText('no core runs on web01')).toBeVisible();
		await expect(card.getByText('scripts/server/install.sh')).toBeVisible();
		await expect(page.getByTestId('server-reconnect')).toBeVisible();
		await card.getByRole('button', { name: 'New SSH tab' }).click();
		await expect(page.getByTestId('server-tab')).toHaveCount(2);
	});

	test('@smoke a host that drops shows a banner while it retries', async ({ page }) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			coreHosts: { s1: { state: 'connecting', error: 'the connection to the core closed' } },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		const banner = page.getByTestId('host-status');
		await expect(banner).toHaveAttribute('data-state', 'connecting');
		await expect(banner).toContainText('Your shell keeps running on the server');
		await expect(banner.getByTestId('host-reconnect')).toBeVisible();
	});

	const hostMenu = async (page: import('@playwright/test').Page, item: string) => {
		const row = page.getByTestId('server-row-web01');
		await row.hover();
		await row.getByRole('button', { name: 'web01 actions' }).click();
		await page.getByTestId(item).click();
	};

	test('@smoke a new agent session runs on the host, and closing its tab leaves it running', async ({
		page,
	}) => {
		await installMockBridge(page, { serverBook: hostBook });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-new-agent');
		const d = page.getByTestId('host-agent-dialog');
		await d.getByTestId('host-agent-path').fill('app');
		await d.getByRole('button', { name: 'Start' }).click();
		await expect(d.getByText('not an absolute path: app')).toBeVisible();
		expect(await calls(page, 'terminal_spawn')).toHaveLength(0);

		await d.getByTestId('host-agent-path').fill('/srv/app');
		await d.getByRole('button', { name: 'Start' }).click();
		await expect(d).toHaveCount(0);
		const tab = page.getByTestId('server-tab');
		await expect(tab).toContainText('web01 · app');
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
		const [spawn] = await calls(page, 'terminal_spawn');
		expect(spawn.args).toMatchObject({
			hostId: 's1',
			opts: { projectId: 'host-project:/srv/app', cwd: '/srv/app', agent: 'claude' },
		});
		expect((spawn.args as { opts: { clientKey: string } }).opts.clientKey).toMatch(/^ssh:/);

		await tab.getByRole('button', { name: 'Close web01' }).click();
		await expect(tab).toHaveCount(0);
		expect(await calls(page, 'terminal_kill')).toHaveLength(0);
	});

	test('@smoke Browse lists the host folders only when pressed', async ({ page }) => {
		const entry = (name: string, isDir: boolean) => ({
			name,
			isDir,
			isSymlink: false,
			size: 0,
			mtime: null,
		});
		await installMockBridge(page, {
			serverBook: hostBook,
			remoteDirs: {
				'/srv': {
					path: '/srv',
					entries: [
						entry('app', true),
						entry('notes.txt', false),
						{ ...entry('data', false), isSymlink: true },
					],
					truncated: false,
				},
				'/srv/app': { path: '/srv/app', entries: [], truncated: false },
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-new-agent');
		const d = page.getByTestId('host-agent-dialog');
		await d.getByTestId('host-agent-path').fill('/srv');
		expect(await calls(page, 'sftp_list')).toHaveLength(0);

		await d.getByTestId('host-agent-browse').click();
		const folder = d.getByTestId('host-agent-folder');
		await expect(folder).toHaveText(['app', 'data']);
		// Browse on the same folder asks again: it is the retry after an error.
		await d.getByTestId('host-agent-browse').click();
		await expect.poll(async () => (await calls(page, 'sftp_list')).length).toBe(2);
		await expect(d.getByText('notes.txt')).toHaveCount(0);
		await folder.first().focus();
		await page.keyboard.press('Enter');
		await expect(d.getByTestId('host-agent-path')).toHaveValue('/srv/app');
		// The keyboard stays in the list after a step.
		await expect(d.getByRole('button', { name: '..' })).toBeFocused();
		await expect(d).toBeVisible();

		await d.getByRole('button', { name: 'Start' }).click();
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
		const [spawn] = await calls(page, 'terminal_spawn');
		expect(spawn.args).toMatchObject({ opts: { cwd: '/srv/app' } });
	});

	test('@smoke the host lists its agents without a tab, and ending one asks first', async ({
		page,
	}) => {
		const agent = {
			id: 'host-agent',
			sessionId: 'sess-api',
			projectId: 'host-project:/srv/api',
			status: 'idle',
			lastActivity: 0,
			kind: 'agent',
			clientKey: null,
			cwd: '/srv/api',
			agent: 'codex',
		};
		await installMockBridge(page, { serverBook: hostBook, liveTerminals: [agent] });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-sessions');
		const d = page.getByTestId('host-sessions-dialog');
		await d.getByTestId('host-session').filter({ hasText: '/srv/api' }).click();
		await expect(d).toHaveCount(0);
		await expect(page.getByTestId('server-tab')).toContainText('web01 · api');
		await expect(page.getByTestId('server-terminal')).toBeVisible();
		// Found by its session id: nothing new starts.
		expect(await calls(page, 'terminal_spawn')).toHaveLength(0);

		await page.getByTestId('host-end-session').click();
		const end = page.getByTestId('end-host-session-dialog');
		await expect(end).toContainText('Codex stops on the server');
		expect(await calls(page, 'terminal_kill')).toHaveLength(0);
		await end.getByTestId('end-host-session').click();
		await expect.poll(async () => (await calls(page, 'terminal_kill')).length).toBe(1);
		const [kill] = await calls(page, 'terminal_kill');
		expect(kill.args).toMatchObject({ hostId: 's1', id: 'host-agent' });
		await expect(page.getByTestId('server-tab')).toHaveCount(0);
	});

	test('@smoke a host agent that ended is resumed only by the human', async ({ page }) => {
		await page.addInitScript(() => {
			const tab = {
				key: 'ssh:agent',
				serverId: 's1',
				terminalId: null,
				dead: false,
				via: 'core',
				hostSession: {
					sessionId: 'sess-gone',
					projectId: 'host-project:/srv/app',
					agent: 'claude',
					cwd: '/srv/app',
				},
			};
			localStorage.setItem(
				'locus.servers',
				JSON.stringify({ state: { tabs: [tab], active: 'ssh:agent', collapsed: [] }, version: 0 }),
			);
		});
		await installMockBridge(page, { serverBook: hostBook });
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-reconnect').click();
		await expect(page.getByText('The session ended on the server.')).toBeVisible();
		expect(await calls(page, 'terminal_spawn')).toHaveLength(0);

		await page.getByTestId('host-resume').click();
		await expect.poll(async () => (await calls(page, 'terminal_spawn')).length).toBe(1);
		const [spawn] = await calls(page, 'terminal_spawn');
		expect(spawn.args).toMatchObject({
			hostId: 's1',
			opts: { sessionId: 'sess-gone', clientKey: 'ssh:agent', cwd: '/srv/app' },
		});
	});

	const hostProject = {
		id: 'hp1',
		realPath: '/srv/app',
		displayName: 'app',
		lastSessionAt: null,
		sessionCount: 0,
		missing: false,
	} as unknown as NonNullable<TestFixture['hostProjects']>[number];

	test('@smoke a connected host lists its projects, whose panels read no local disk', async ({
		page,
	}) => {
		const agent = {
			id: 'host-agent',
			sessionId: 'sess-app',
			projectId: 'hp1',
			status: 'idle',
			lastActivity: 0,
			kind: 'agent',
			clientKey: null,
			cwd: '/srv/app',
			agent: 'claude',
		};
		await installMockBridge(page, {
			...fixtureOneProjectOneSession,
			serverBook: hostBook,
			hostProjects: [hostProject],
			liveTerminals: [agent],
		});
		await page.goto('/');
		// No core tab: no section, and nothing asked the host.
		await expect(page.getByTestId('mode-servers')).toBeVisible();
		await expect(page.getByTestId('host-projects')).toHaveCount(0);
		expect(await calls(page, 'core_project_list')).toHaveLength(0);

		await page.getByTestId('mode-servers').click();
		await page.getByTestId('server-row-web01').dblclick();
		await expect(page.getByTestId('server-terminal')).toBeVisible();
		await page.getByTestId('mode-sessions').click();
		await openProjects(page);
		const section = page.getByTestId('host-projects');
		await expect(section).toHaveAttribute('data-server', 'web01');
		await section.getByTestId('host-project').click();
		const view = page.getByTestId('host-project-view');
		await expect(view).toContainText('web01 · /srv/app');

		await page.getByRole('button', { name: 'Toggle file tree' }).click();
		await expect(page.getByText('Not available on a remote host.')).toBeVisible();
		const local = await page.evaluate(() =>
			(window.__LOCUS_TEST_CALLS__ ?? []).filter((c) =>
				(JSON.stringify(c.args) ?? '').includes('hp1'),
			),
		);
		expect(
			local.map((c) => c.name).filter((n) => !n.startsWith('core_') && n !== 'terminal_list'),
		).toEqual([]);

		await view.getByTestId('host-project-agent').click();
		await expect(page.getByTestId('server-mode')).toBeVisible();
		await expect(page.getByTestId('server-tab').filter({ hasText: 'web01 · app' })).toHaveCount(1);

		// Start from the page: the agent spawns only when its tab mounts, in Server mode.
		await page.getByTestId('mode-sessions').click();
		await openProjects(page);
		await section.getByTestId('host-project').click();
		await expect(page.getByTestId('projects-dialog')).toBeHidden();
		await view.getByRole('button', { name: 'New agent session' }).click();
		await expect(page.getByTestId('host-agent-path')).toHaveValue('/srv/app');
		await page.getByRole('button', { name: 'Start' }).click();
		await expect(page.getByTestId('server-mode')).toBeVisible();
		await expect(page.getByTestId('server-tab').filter({ hasText: 'web01 · app' })).toHaveCount(2);
	});

	// F52: a phone pairs with a host from its menu, and its list has Revoke.
	const pixel = {
		id: 'phone-1',
		name: 'Pixel 8',
		role: 'owner' as const,
		scopes: ['read', 'answer', 'input', 'lifecycle', 'device-self'] as const,
		fingerprint: 'SHA256:phonekey',
		pairedAt: 1_700_000_000,
		lastUsedAt: 1_700_000_100,
		revokedAt: null,
		revokedReason: null,
	};

	test('@smoke pairing a phone opens the listener, shows a code and allows the phone', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			phones: { devices: [{ ...pixel, scopes: [...pixel.scopes] }] },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-pair-phone');
		const d = page.getByTestId('pair-phone-dialog');
		// Tailscale first, by its interface.
		await expect(d.getByTestId('phone-bind')).toContainText('100.101.2.3 (tailscale0)');
		await d.getByTestId('phone-listen').click();
		const [listen] = await calls(page, 'phone_listen');
		expect(listen.args).toMatchObject({ bind: '100.101.2.3', port: 6768, hostId: 's1' });

		await d.getByTestId('phone-show-code').click();
		const [offer] = await calls(page, 'phone_offer');
		expect(offer.args).toMatchObject({
			role: 'owner',
			endpoints: ['ws://100.101.2.3:6768/locus/1'],
			teammateInput: false,
		});
		await expect(d.getByTestId('phone-qr').locator('svg')).toBeVisible();

		await page.evaluate(() =>
			window.__LOCUS_EMIT__?.('phone:pair-request', {
				offerId: 'mock-offer',
				deviceName: 'Pixel 8',
				fingerprint: 'SHA256:phonekey',
			}),
		);
		await expect(d.getByTestId('phone-pair-request')).toContainText('SHA256:phonekey');
		await d.getByRole('button', { name: 'Allow' }).click();
		await expect(d.getByTestId('phone-pair-result')).toHaveText('Pixel 8 is paired.');
		const [allow] = await calls(page, 'phone_allow');
		expect(allow.args).toMatchObject({ offerId: 'mock-offer', allow: true });
		await d.getByRole('button', { name: 'Done' }).click();
		await expect(d).toHaveCount(0);
		// Decided: closing does not cancel it.
		expect(await calls(page, 'phone_cancel_offer')).toHaveLength(0);
	});

	test('@smoke a phone paired from another desktop is shown with Revoke, one allowed here is not', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			phones: {
				status: {
					available: true,
					listening: true,
					bind: '10.0.0.4',
					port: 6768,
					cap: ['read', 'answer', 'device-self'],
					candidates: [],
				},
				devices: [{ ...pixel, scopes: ['read', 'answer', 'device-self'] }],
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-pair-phone');
		const d = page.getByTestId('pair-phone-dialog');
		// The owner's preset under the host's cap.
		await expect(d.getByTestId('phone-scopes')).toHaveText(
			'It will be able to: read, answer, device-self.',
		);
		await d.getByTestId('phone-show-code').click();
		const [offer] = await calls(page, 'phone_offer');
		expect(offer.args).toMatchObject({ scopes: ['read', 'answer', 'device-self'] });
		await expect(d.getByTestId('phone-qr')).toBeVisible();
		await page.evaluate(() =>
			window.__LOCUS_EMIT__?.('phone:pair-request', {
				offerId: 'mock-offer',
				deviceName: 'Pixel 8',
				fingerprint: 'SHA256:phonekey',
			}),
		);
		await d.getByRole('button', { name: 'Allow' }).click();
		await expect(d.getByTestId('phone-pair-result')).toBeVisible();
		await d.getByRole('button', { name: 'Done' }).click();
		const paired = (id: string, name: string, fingerprint: string) =>
			page.evaluate(
				([i, n, f]) =>
					window.__LOCUS_EMIT__?.('phone:paired', {
						device: { id: i, name: n, fingerprint: f },
						allowedBy: 'renderer',
						at: 0,
					}),
				[id, name, fingerprint],
			);
		await paired('phone-1', 'Pixel 8', 'SHA256:phonekey');
		await paired('Stranger', 'Stranger', 'SHA256:other');
		await expect(page.getByText('Paired without this desktop: Stranger')).toBeVisible();
		await expect(page.getByText('Paired without this desktop: Pixel 8')).toHaveCount(0);
		await page.getByRole('button', { name: 'Revoke' }).click();
		await expect.poll(async () => (await calls(page, 'phone_revoke')).length).toBe(1);
		const [revoke] = await calls(page, 'phone_revoke');
		expect(revoke.args).toMatchObject({ deviceId: 'Stranger', hostId: 's1' });
	});

	test('@smoke a teammate preset types only by a separate choice, and closing cancels the phone code', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			phones: {
				status: { available: true, listening: true, bind: '10.0.0.4', port: 7000, candidates: [] },
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-pair-phone');
		const d = page.getByTestId('pair-phone-dialog');
		await d.getByTestId('phone-role').click();
		await page.getByRole('option', { name: /teammate/ }).click();
		await d.getByTestId('phone-show-code').click();
		const [offer] = await calls(page, 'phone_offer');
		expect(offer.args).toMatchObject({
			role: 'teammate',
			scopes: ['read', 'answer', 'device-self'],
			endpoints: ['ws://10.0.0.4:7000/locus/1'],
			teammateInput: false,
		});
		await d.getByRole('button', { name: 'Cancel' }).click();
		await expect(d).toHaveCount(0);
		await expect.poll(async () => (await calls(page, 'phone_cancel_offer')).length).toBe(1);
	});

	test('@smoke a host with phones this desktop never saw says so once, and Keep adopts them', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			phones: { devices: [{ ...pixel, scopes: [...pixel.scopes] }] },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-phones');
		// First run: one notice for the host, not an alarm per phone.
		await expect(page.getByText("One phone on web01 is not in this desktop's list")).toBeVisible();
		await expect(page.getByText('Paired without this desktop: Pixel 8')).toHaveCount(0);
		const d = page.getByTestId('phones-dialog');
		await expect(d.getByTestId('phone-device-phone-1')).toContainText(
			'Paired without this desktop',
		);
		await d.getByRole('button', { name: 'Keep these phones' }).click();
		await expect(d.getByTestId('phones-unknown')).toHaveCount(0);
		await expect(d.getByTestId('phone-device-phone-1')).not.toContainText(
			'Paired without this desktop',
		);
		const ledger = await page.evaluate(() => localStorage.getItem('locus.phoneLedger'));
		expect(JSON.parse(ledger ?? '{}')).toMatchObject({
			v: 2,
			hosts: {
				s1: { reviewed: true, entries: [{ deviceId: 'phone-1', fingerprint: 'SHA256:phonekey' }] },
			},
		});
		// Keep clears the notice it answered.
		await expect(page.getByText("One phone on web01 is not in this desktop's list")).toHaveCount(0);
	});

	test('@smoke a phone missing from a known host is flagged with Revoke on connection', async ({
		page,
	}) => {
		await page.addInitScript(() =>
			localStorage.setItem(
				'locus.phoneLedger',
				JSON.stringify({
					v: 2,
					hosts: {
						s1: {
							reviewed: true,
							entries: [{ deviceId: 'other', fingerprint: 'x', allowedAt: 0 }],
						},
					},
				}),
			),
		);
		await installMockBridge(page, {
			serverBook: hostBook,
			phones: { devices: [{ ...pixel, scopes: [...pixel.scopes] }] },
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-phones');
		await expect(page.getByText('Paired without this desktop: Pixel 8')).toBeVisible();
		await page.keyboard.press('Escape');
		await page.getByRole('button', { name: 'Revoke' }).click();
		await expect.poll(async () => (await calls(page, 'phone_revoke')).length).toBe(1);
	});

	test('@smoke the phones list shows activity and revokes after a second click', async ({
		page,
	}) => {
		await installMockBridge(page, {
			serverBook: hostBook,
			phones: {
				devices: [{ ...pixel, scopes: [...pixel.scopes] }],
				audit: [
					{ id: 1, at: 1_700_000_100, deviceId: 'phone-1', method: 'terminal.list', result: 'ok' },
				],
			},
		});
		await page.goto('/');
		await page.getByTestId('mode-servers').click();
		await hostMenu(page, 'host-phones');
		const row = page.getByTestId('phones-dialog').getByTestId('phone-device-phone-1');
		await expect(row).toContainText('Pixel 8');
		await row.getByRole('button', { name: 'Activity' }).click();
		await expect(row).toContainText('terminal.list ok');
		await row.getByRole('button', { name: 'Revoke', exact: true }).click();
		expect(await calls(page, 'phone_revoke')).toHaveLength(0);
		await row.getByRole('button', { name: 'Revoke Pixel 8' }).click();
		await expect.poll(async () => (await calls(page, 'phone_revoke')).length).toBe(1);
		const [revoke] = await calls(page, 'phone_revoke');
		expect(revoke.args).toMatchObject({ deviceId: 'phone-1', hostId: 's1' });
	});
});
