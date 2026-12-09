/**
 * F52 — Locus, the phone app, in a browser with its mock bridge at a phone's
 * size: the hosts it keeps, pairing by link, a host's terminals, a terminal's
 * screen and unpairing. The protocol itself is the Rust suite's.
 */
import { expect, type Page, test } from '@playwright/test';

const HOST = {
	hostId: 'h1',
	hostName: 'build-box',
	deviceId: 'd1',
	deviceName: 'Pixel 9',
	role: 'owner',
	scopes: ['read', 'answer', 'input', 'lifecycle', 'device-self'],
	pairAgain: false,
};

const TERMINAL = {
	id: 't1',
	sessionId: 's1',
	projectId: 'p1',
	status: 'running',
	lastActivity: 0,
	kind: 'agent',
	clientKey: null,
	cwd: '/home/me/shop',
	agent: 'claude',
};

async function open(page: Page, mock: object) {
	await page.addInitScript((m) => {
		window.__LOCUS_MOCK__ = m;
	}, mock);
	await page.goto('/');
}

test('@smoke with no host, the phone says how to pair one', async ({ page }) => {
	await open(page, {});
	await expect(page.getByText('No host yet')).toBeVisible();
	await page.getByRole('button', { name: 'Pair a host' }).click();
	await expect(page.getByRole('heading', { name: 'Pair a host' })).toBeVisible();
});

test('@smoke pairing shows the phone key, waits for the desk, then opens the host', async ({
	page,
}) => {
	await open(page, {
		fingerprint: 'SHA256:phonekey',
		pairs: HOST,
		calls: { h1: { 'terminal.list': [] } },
	});
	await page.getByRole('button', { name: 'Pair a host' }).click();
	await expect(page.getByTestId('fingerprint')).toHaveText('SHA256:phonekey');
	const pair = page.getByRole('button', { name: 'Pair', exact: true });
	await expect(pair).toBeDisabled();
	await page.getByLabel('Pairing link').fill('https://example.com');
	await pair.click();
	await expect(page.getByRole('alert')).toContainText('Not a pairing link');
	await page.getByLabel('Pairing link').fill('locus://pair?code=abc');
	await pair.click();
	await expect(page.getByRole('heading', { name: 'build-box' })).toBeVisible();
	await expect(page.getByText('Nothing running.')).toBeVisible();
	// Back goes to the list, which now holds the host.
	await page.getByRole('button', { name: 'Back' }).click();
	await expect(page.getByRole('button', { name: /build-box/ })).toBeVisible();
});

test('@smoke a build that cannot pair says so', async ({ page }) => {
	await open(page, {});
	await page.getByRole('button', { name: 'Pair a host' }).click();
	await page.getByLabel('Pairing link').fill('locus://pair?code=abc');
	await page.getByRole('button', { name: 'Pair', exact: true }).click();
	await expect(page.getByRole('alert')).toHaveText('This build cannot pair yet');
});

test('@smoke a host lists its terminals and a terminal shows its screen', async ({ page }) => {
	await open(page, {
		hosts: [HOST],
		calls: { h1: { 'terminal.list': [TERMINAL] } },
		screens: { t1: 'hello from the host' },
	});
	await page.getByRole('button', { name: /build-box/ }).click();
	await page.getByRole('button', { name: /claude · shop/ }).click();
	await expect(page.getByTestId('terminal')).toContainText('hello from the host');
	// Android's back gesture is the history's back.
	await page.goBack();
	await expect(page.getByRole('heading', { name: 'build-box' })).toBeVisible();
});

test('@smoke the phone unpairs itself after a confirmation', async ({ page }) => {
	const device = {
		id: 'd1',
		name: 'Pixel 9',
		role: 'owner',
		scopes: ['read', 'device-self'],
		fingerprint: 'SHA256:phonekey',
		pairedAt: 0,
		lastUsedAt: 0,
		revokedAt: null,
		revokedReason: null,
	};
	await open(page, {
		hosts: [HOST],
		calls: { h1: { 'terminal.list': [], 'device.self': device, 'device.revokeSelf': null } },
	});
	await page.getByRole('button', { name: /build-box/ }).click();
	await page.getByRole('button', { name: 'This phone' }).click();
	await expect(page.getByText('SHA256:phonekey')).toBeVisible();
	await page.getByRole('button', { name: 'Unpair this phone' }).click();
	await page.getByRole('button', { name: 'Unpair', exact: true }).click();
	await expect(page.getByText('No host yet')).toBeVisible();
});

test('@smoke a host that cannot be told is forgotten here instead', async ({ page }) => {
	// No `device.revokeSelf` answer: the host refuses, as one that revoked it would.
	await open(page, { hosts: [HOST], calls: { h1: { 'terminal.list': [] } } });
	await page.getByRole('button', { name: /build-box/ }).click();
	await page.getByRole('button', { name: 'This phone' }).click();
	await page.getByRole('button', { name: 'Unpair this phone' }).click();
	await page.getByRole('button', { name: 'Unpair', exact: true }).click();
	await expect(page.getByRole('alert')).toBeVisible();
	await page.getByRole('button', { name: 'Forget here' }).click();
	await expect(page.getByText('No host yet')).toBeVisible();
});

test('@smoke a phone with a camera scans the code into the link', async ({ page }) => {
	await open(page, { scan: 'locus://pair?code=scanned' });
	await page.getByRole('button', { name: 'Pair a host' }).click();
	await page.getByRole('button', { name: "Scan the desk's code" }).click();
	await expect(page.getByLabel('Pairing link')).toHaveValue('locus://pair?code=scanned');
});

test('@smoke without a camera there is no scan button', async ({ page }) => {
	await open(page, {});
	await page.getByRole('button', { name: 'Pair a host' }).click();
	await expect(page.getByRole('button', { name: "Scan the desk's code" })).toHaveCount(0);
});

test('@smoke a link the app is opened with goes to Pair, filled in', async ({ page }) => {
	await open(page, { link: 'locus://pair?code=opened' });
	await expect(page.getByLabel('Pairing link')).toHaveValue('locus://pair?code=opened');
	// Back from there is the list.
	await page.getByRole('button', { name: 'Back' }).click();
	await expect(page.getByText('No host yet')).toBeVisible();
});

test('@smoke a link that arrives on a host goes to Pair, one back above the list', async ({
	page,
}) => {
	await open(page, { hosts: [HOST], calls: { h1: { 'terminal.list': [] } } });
	await page.getByRole('button', { name: /build-box/ }).click();
	await expect(page.getByRole('heading', { name: 'build-box' })).toBeVisible();
	await page.evaluate(() =>
		window.dispatchEvent(new CustomEvent('locus-mock-link', { detail: 'locus://pair?code=warm' })),
	);
	await expect(page.getByLabel('Pairing link')).toHaveValue('locus://pair?code=warm');
	await page.goBack();
	await expect(page.getByRole('heading', { name: 'build-box' })).toHaveCount(0);
	await expect(page.getByRole('button', { name: /build-box/ })).toBeVisible();
});

/** Opens TERMINAL on a host with these scopes; `lease` answers `lease.open`. */
async function openTerminal(page: Page, scopes: string[], lease = true) {
	const calls: Record<string, unknown> = { 'terminal.list': [TERMINAL] };
	if (lease) calls['lease.open'] = { idleMs: 600_000, capMs: 3_600_000 };
	await open(page, { hosts: [{ ...HOST, scopes }], calls: { h1: calls }, screens: { t1: '$ ' } });
	await page.getByRole('button', { name: /build-box/ }).click();
	await page.getByRole('button', { name: /claude · shop/ }).click();
	await expect(page.getByTestId('terminal')).toContainText('$');
}

const written = (page: Page) => page.evaluate(() => window.__LOCUS_MOCK__?.written ?? []);

test('@smoke without input a terminal is read only', async ({ page }) => {
	await openTerminal(page, ['read']);
	await expect(page.getByRole('button', { name: 'Type' })).toHaveCount(0);
	await expect(page.getByLabel('Line to send')).toHaveCount(0);
});

test('@smoke Type opens the lease, then Send types the line and Enter', async ({ page }) => {
	await openTerminal(page, ['read', 'input']);
	await page.getByRole('button', { name: 'Type' }).click();
	await page.getByLabel('Line to send').fill('ls -la');
	await page.getByRole('button', { name: 'Send' }).click();
	expect(await written(page)).toEqual(['ls -la\r']);
	await expect(page.getByLabel('Line to send')).toHaveValue('');
	// The key row sends what a phone keyboard lacks.
	await page.getByRole('button', { name: '^C' }).click();
	expect(await written(page)).toEqual(['ls -la\r', '\x03']);
	// Live keys: each key as typed, under the sticky Ctrl and Alt.
	await page.getByRole('button', { name: 'Live keys' }).click();
	await page.getByRole('button', { name: 'Ctrl', exact: true }).click();
	await page.keyboard.type('c');
	await page.getByRole('button', { name: 'Alt', exact: true }).click();
	await page.getByRole('button', { name: 'Esc' }).click();
	expect(await written(page)).toEqual(['ls -la\r', '\x03', '\x03', '\x1b\x1b']);
});

test('@smoke several lines ask first, and a paste over 64 KiB is refused', async ({ page }) => {
	await openTerminal(page, ['read', 'input']);
	await page.getByRole('button', { name: 'Type' }).click();
	await page.getByLabel('Line to send').fill('make\nmake test');
	await page.getByRole('button', { name: 'Send' }).click();
	await expect(page.getByText('Run 2 lines, one after another?')).toBeVisible();
	expect(await written(page)).toEqual([]);
	await page.getByRole('button', { name: 'Run 2 lines' }).click();
	expect(await written(page)).toEqual(['make\rmake test\r']);

	await page.getByLabel('Line to send').fill('x'.repeat(64 * 1024 + 1));
	await page.getByRole('button', { name: 'Send' }).click();
	await expect(page.getByRole('alert')).toContainText('Over 64 KiB');
	expect(await written(page)).toHaveLength(1);
});

test('@smoke a lease the host refuses leaves the terminal read only', async ({ page }) => {
	await openTerminal(page, ['read', 'input'], false);
	await page.getByRole('button', { name: 'Type' }).click();
	await expect(page.getByRole('alert')).toContainText('Could not unlock typing');
	await expect(page.getByLabel('Line to send')).toHaveCount(0);
});
