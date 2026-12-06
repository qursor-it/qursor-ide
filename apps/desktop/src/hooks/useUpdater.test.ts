import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	windows: true,
	calls: [] as string[],
	installFails: false,
	suspendFails: false,
	resumeFails: false,
	relaunchFails: false,
	notSuspended: 0,
	toasts: [] as string[],
	/** The toasts already shown when the app asked for its core back. */
	toastsAtResume: [] as string[],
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
		coreSuspendAll: () => {
			h.calls.push('coreSuspendAll');
			return h.suspendFails
				? Promise.reject(new Error('qursor-core did not answer'))
				: Promise.resolve({ suspended: 1, notSuspended: h.notSuspended });
		},
		coreResumeAfterFailedUpdate: () => {
			h.calls.push('coreResumeAfterFailedUpdate');
			h.toastsAtResume = [...h.toasts];
			return h.resumeFails ? Promise.reject(new Error('no core')) : Promise.resolve();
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
	relaunch: () => {
		h.calls.push('relaunch');
		return h.relaunchFails ? Promise.reject(new Error('relaunch refused')) : Promise.resolve();
	},
}));

/** A fresh module per test: the staged update is module state. */
async function updater() {
	vi.resetModules();
	const { useUpdaterStore } = await import('@store/updaterStore');
	// Named, not spread: knip cannot follow a spread of a dynamic import.
	const { check, restart, isUpdating } = await import('./useUpdater');
	return { check, restart, isUpdating, store: useUpdaterStore };
}

describe('updater', () => {
	beforeEach(() => {
		vi.stubEnv('DEV', false);
		h.calls = [];
		h.toasts = [];
		h.installFails = false;
		h.suspendFails = false;
		h.resumeFails = false;
		h.relaunchFails = false;
		h.notSuspended = 0;
	});

	it('on Windows the background check downloads and never installs', async () => {
		h.windows = true;
		const { check, store } = await updater();
		await check();
		expect(h.calls).toEqual(['download']);
		expect(store.getState().state).toEqual({ phase: 'ready', version: '9.9.9' });
	});

	it('on Windows restart installs after the core has suspended its sessions', async () => {
		h.windows = true;
		const { check, restart, isUpdating } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.calls).toContain('relaunch'));
		expect(h.calls).toEqual(['download', 'coreSuspendAll', 'install', 'relaunch']);
		// The core is gone until the relaunch: nothing may try to resume a tab.
		expect(isUpdating()).toBe(true);
	});

	it('a second restart while the first runs does nothing', async () => {
		h.windows = true;
		const { check, restart } = await updater();
		await check();
		const first = restart();
		await restart();
		await first;
		expect(h.calls).toEqual(['download', 'coreSuspendAll', 'install', 'relaunch']);
	});

	it('on Windows a failed install is reported and the app does not relaunch', async () => {
		h.windows = true;
		h.installFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart, store, isUpdating } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.toasts).toEqual(['Could not install 9.9.9']));
		// The app takes its core back, and a retry is not swallowed.
		expect(h.calls).toEqual([
			'download',
			'coreSuspendAll',
			'install',
			'coreResumeAfterFailedUpdate',
		]);
		expect(isUpdating()).toBe(false);
		expect(store.getState().state).toEqual({ phase: 'error', message: 'installer gone' });
		// Said before the core is asked back, which may take a while or fail.
		expect(h.toastsAtResume).toEqual(['Could not install 9.9.9']);
	});

	it('a core that cannot be taken back after a failed install is said too', async () => {
		h.windows = true;
		h.installFails = true;
		h.resumeFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart, isUpdating } = await updater();
		await check();
		await restart();
		expect(h.toasts).toEqual(['Could not install 9.9.9', 'Could not restart qursor-core']);
		expect(isUpdating()).toBe(false);
	});

	it('a core that does not suspend is reported and nothing is installed', async () => {
		h.windows = true;
		h.suspendFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart, store, isUpdating } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.toasts).toEqual(['Could not install 9.9.9']));
		expect(h.calls).toEqual(['download', 'coreSuspendAll']);
		expect(store.getState().state).toEqual({
			phase: 'error',
			message: 'qursor-core did not answer',
		});
		// No relaunch is coming: a suspended tab in front may resume again.
		expect(isUpdating()).toBe(false);
	});

	it('a failed update tells the store, so a suspended tab in front resumes again', async () => {
		h.windows = true;
		h.installFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart, store } = await updater();
		await check();
		// What Terminal's resume effect subscribes to: no resume while it is
		// true, and the effect runs again when it turns false.
		const seen: boolean[] = [];
		store.subscribe((s, prev) => {
			if (s.updating !== prev.updating) seen.push(s.updating);
		});
		await restart();
		expect(seen).toEqual([true, false]);
	});

	it('elsewhere too a core that does not suspend stops the relaunch', async () => {
		h.windows = false;
		h.suspendFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.toasts).toEqual(['Could not install 9.9.9']));
		expect(h.calls).toEqual(['downloadAndInstall', 'coreSuspendAll']);
	});

	it('elsewhere a relaunch that fails takes the core back', async () => {
		h.windows = false;
		h.relaunchFails = true;
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { check, restart, isUpdating } = await updater();
		await check();
		await restart();
		expect(h.calls).toEqual([
			'downloadAndInstall',
			'coreSuspendAll',
			'relaunch',
			'coreResumeAfterFailedUpdate',
		]);
		expect(h.toasts).toEqual(['Could not install 9.9.9']);
		expect(isUpdating()).toBe(false);
	});

	it('sessions that did not suspend in time are logged', async () => {
		h.windows = false;
		h.notSuspended = 2;
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { check, restart } = await updater();
		await check();
		await restart();
		expect(warn).toHaveBeenCalledWith('2 sessions did not suspend in time');
	});

	it('elsewhere the check installs and restart only relaunches', async () => {
		h.windows = false;
		const { check, restart } = await updater();
		await check();
		restart();
		await vi.waitFor(() => expect(h.calls).toContain('relaunch'));
		expect(h.calls).toEqual(['downloadAndInstall', 'coreSuspendAll', 'relaunch']);
	});
});
