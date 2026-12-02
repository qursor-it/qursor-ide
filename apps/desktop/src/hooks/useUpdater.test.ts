import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	windows: true,
	calls: [] as string[],
	installFails: false,
	toasts: [] as string[],
}));

vi.mock('react', () => ({ useEffect: () => {} }));
vi.mock('@factorai/ui', () => ({
	toast: { error: (title: string) => void h.toasts.push(title) },
}));
vi.mock('@lib/platform', () => ({ isWindows: () => h.windows }));
vi.mock('@lib/tauri', () => ({
	isTauri: () => true,
	recordMockCall: () => {},
	mockFoundUpdate: () => null,
	mockStagedUpdate: () => null,
	mockUpdateFailure: () => null,
	cmd: {
		checkUpdate: () => Promise.resolve({ channel: 'stable', update: { version: '9.9.9' } }),
		coreShutdown: () => {
			h.calls.push('coreShutdown');
			return Promise.resolve();
		},
	},
}));
vi.mock('@tauri-apps/plugin-updater', () => ({
	Update: class {
		version = '9.9.9';
		download = () => void h.calls.push('download');
		install = () => {
			h.calls.push('install');
			return h.installFails ? Promise.reject(new Error('installer gone')) : Promise.resolve();
		};
		downloadAndInstall = () => void h.calls.push('downloadAndInstall');
	},
}));
vi.mock('@tauri-apps/plugin-process', () => ({
	relaunch: () => void h.calls.push('relaunch'),
}));

/** A fresh module per test: the staged update is module state. */
async function updater() {
	vi.resetModules();
	const { useUpdaterStore } = await import('@store/updaterStore');
	return { ...(await import('./useUpdater')), store: useUpdaterStore };
}

describe('updater', () => {
	beforeEach(() => {
		vi.stubEnv('DEV', false);
		h.calls = [];
		h.toasts = [];
		h.installFails = false;
	});

	it('on Windows the background check downloads and never installs', async () => {
		h.windows = true;
		const { check, store } = await updater();
		await check();
		expect(h.calls).toEqual(['download']);
		expect(store.getState().state).toEqual({ phase: 'ready', version: '9.9.9' });
	});

	it('on Windows restart installs after the core has stopped', async () => {
		h.windows = true;
		const { check, restart } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.calls).toContain('relaunch'));
		expect(h.calls).toEqual(['download', 'coreShutdown', 'install', 'relaunch']);
	});

	it('on Windows a failed install is reported and the app does not relaunch', async () => {
		h.windows = true;
		h.installFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart, store } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.toasts).toEqual(['Could not install 9.9.9']));
		expect(h.calls).toEqual(['download', 'coreShutdown', 'install']);
		expect(store.getState().state).toEqual({ phase: 'error', message: 'installer gone' });
	});

	it('elsewhere the check installs and restart only relaunches', async () => {
		h.windows = false;
		const { check, restart } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.calls).toContain('relaunch'));
		expect(h.calls).toEqual(['downloadAndInstall', 'coreShutdown', 'relaunch']);
	});
});
