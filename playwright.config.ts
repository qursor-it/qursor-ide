import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.PLAYWRIGHT_PORT ?? '1420';
const BASE_URL = `http://localhost:${PORT}`;
const MOBILE_PORT = process.env.PLAYWRIGHT_MOBILE_PORT ?? '1430';
const MOBILE_URL = `http://localhost:${MOBILE_PORT}`;

/**
 * Playwright runs against the renderer in browser-only mode (`pnpm vite:dev`),
 * not against the Tauri shell.
 *
 * The renderer detects browser-only mode via `isTauri()` in `lib/tauri.ts`
 * and falls back to `mockInvoke()`. Tests can install richer mock data via
 * `installMockBridge(page, fixture)` (see `tests/smoke/fixtures.ts`).
 */
export default defineConfig({
	testDir: './tests/smoke',
	testMatch: '**/*.spec.ts',
	timeout: 30_000,
	expect: { timeout: 5_000 },
	fullyParallel: false,
	forbidOnly: !!process.env.CI,
	// One retry everywhere, not only in CI (2026-08-31). The failure it absorbs
	// is not the app's: Chromium aborts every in-flight request with
	// `net::ERR_NETWORK_CHANGED` when the kernel reports a network change, and it
	// watches netlink to find out. A machine running docker or tailscale produces
	// that constantly — `ip monitor all` on the machine this was diagnosed on
	// counted 177 events in 90 seconds, veths appearing and disappearing under a
	// compose bridge. In dev the renderer is some 800 module requests, so a burst
	// lands mid-load often enough to matter — react-dom among the casualties — and
	// the app then never mounts. What the test reports is a locator that never
	// resolves and thirty seconds of waiting, which reads exactly like a broken
	// selector.
	//
	// A retry tells the two apart rather than hiding one: a real break fails both
	// attempts, and `installMockBridge` prints the aborted requests either way
	// (see `tests/smoke/fixtures.ts`), so a flaky pass still says what happened.
	retries: 1,
	workers: 1,
	reporter: process.env.CI ? 'github' : 'list',
	use: {
		baseURL: BASE_URL,
		trace: 'retain-on-failure',
		screenshot: 'only-on-failure',
	},
	projects: [
		{
			name: 'chromium',
			// The phone app has its own project, server and screen size.
			testIgnore: 'mobile/**',
			// **The window the app actually opens at**, not Chrome's 1280×720 phone
			// of a desktop. `tauri.conf.json` asks for 1400×900 with a 1100
			// minimum, and since ADR-0037 the layout answers differently on either
			// side of a measured threshold — at 1280 every test would run in the
			// narrow host, which is not where a user starts. The narrow host has a
			// test of its own that shrinks the viewport itself.
			//
			// It goes **here** and not in the top-level `use`: a project's `use`
			// replaces it, and `devices['Desktop Chrome']` carries a viewport of
			// its own that would win.
			//
			// **The user agent is pinned to Linux.** `devices['Desktop Chrome']` takes
			// the host's OS, and on Windows `isWindows()` then moves the visible
			// terminal onto the WebGL renderer (PERF-19), which draws no
			// `.xterm-rows` for the specs to read. The suite reads the DOM renderer.
			use: {
				...devices['Desktop Chrome'],
				viewport: { width: 1440, height: 900 },
				userAgent:
					'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36',
			},
		},
		{
			// Locus (F52) in a browser with its mock bridge, at a common Android
			// phone's size in CSS pixels.
			name: 'mobile',
			testMatch: 'mobile/**/*.spec.ts',
			use: {
				...devices['Desktop Chrome'],
				baseURL: MOBILE_URL,
				viewport: { width: 412, height: 915 },
				hasTouch: true,
			},
		},
	],
	webServer: [
		{
			command: `pnpm --filter @factorai/desktop vite:dev --port ${PORT} --strictPort`,
			url: BASE_URL,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			stdout: 'ignore',
			stderr: 'pipe',
		},
		{
			command: `pnpm --filter @factorai/mobile vite:dev --port ${MOBILE_PORT}`,
			url: MOBILE_URL,
			reuseExistingServer: !process.env.CI,
			timeout: 60_000,
			stdout: 'ignore',
			stderr: 'pipe',
		},
	],
});
