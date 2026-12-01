import { getOrCreateTerm, restartSession, resumeSuspended } from '@components/terminal/Terminal';
import { cmd } from '@lib/tauri';
import { markLiveAdopted, useTerminalStore } from '@store/terminalStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The resume path under node: an xterm and a DOM element are faked down to what
// the pool touches, and the core client and the spawn command are mocks.
const { FakeTerm, core, outputs } = vi.hoisted(() => {
	class FakeTerm {
		cols = 80;
		rows = 24;
		options = {};
		written: string[] = [];
		disposed = false;
		private dataListeners = new Set<(d: string) => void>();
		private parsedListeners = new Set<() => void>();
		loadAddon() {}
		open() {}
		attachCustomKeyEventHandler() {}
		focus() {}
		onResize() {
			return { dispose() {} };
		}
		onData(cb: (d: string) => void) {
			this.dataListeners.add(cb);
			return { dispose: () => this.dataListeners.delete(cb) };
		}
		onWriteParsed(cb: () => void) {
			this.parsedListeners.add(cb);
			return { dispose: () => this.parsedListeners.delete(cb) };
		}
		write(data: string | Uint8Array) {
			this.written.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
			for (const cb of this.parsedListeners) cb();
		}
		/** What typing does: xterm hands the keys to `onData`. */
		input(data: string) {
			for (const cb of this.dataListeners) cb(data);
		}
		dispose() {
			this.disposed = true;
		}
	}
	const outputs = new Map<string, (bytes: Uint8Array) => void>();
	const core = {
		attach: vi.fn(async (id: string, onOutput: (bytes: Uint8Array) => void) => {
			outputs.set(id, onOutput);
			return { slot: 7, detach: () => undefined };
		}),
		write: vi.fn(),
		resize: vi.fn(),
		setVisible: vi.fn(),
	};
	return { FakeTerm, core, outputs };
});

vi.mock('@xterm/xterm', () => ({ Terminal: FakeTerm }));
vi.mock('@xterm/addon-search', () => ({ SearchAddon: class {} }));
vi.mock('@xterm/addon-web-links', () => ({ WebLinksAddon: class {} }));
vi.mock('@xterm/addon-unicode-graphemes', () => ({ UnicodeGraphemesAddon: class {} }));
vi.mock('@components/terminal/themes', () => ({ documentXtermTheme: () => ({}) }));
vi.mock('@lib/core/client', () => ({ coreClient: () => core }));
vi.mock('@lib/tauri', async (importOriginal) => ({
	...(await importOriginal<typeof import('@lib/tauri')>()),
	cmd: { terminalSpawn: vi.fn() },
	events: {
		onTerminalExit: vi.fn(async () => () => undefined),
		onDragDrop: vi.fn(async () => () => undefined),
	},
}));

interface FakeEl {
	style: Record<string, string>;
	parentElement: FakeEl | null;
	children: FakeEl[];
	appendChild(child: FakeEl): FakeEl;
	remove(): void;
}

function el(): FakeEl {
	const e: FakeEl = {
		style: {},
		parentElement: null,
		children: [],
		appendChild(child) {
			child.parentElement = e;
			e.children.push(child);
			return child;
		},
		remove() {
			e.parentElement = null;
		},
	};
	return Object.assign(e, {
		className: '',
		querySelector: () => null,
		addEventListener() {},
		removeEventListener() {},
		contains: () => false,
	});
}

vi.stubGlobal('document', { createElement: el, activeElement: null });
vi.stubGlobal('HTMLElement', class {});
markLiveAdopted();

const encoder = new TextEncoder();
const tick = () => new Promise((r) => setTimeout(r, 0));

/** A suspended session's tab, on screen with the screen its agent left. */
function suspendedScreen(sessionId: string) {
	const container = el();
	const old = getOrCreateTerm(sessionId, container as unknown as HTMLElement, () => undefined);
	useTerminalStore.getState().markSuspended(sessionId);
	return {
		container,
		old: old as unknown as { host: FakeEl; term: InstanceType<typeof FakeTerm> },
	};
}

/** The pooled terminal a resume built, beside the old one. */
const resumedHost = (container: FakeEl) => container.children[1];

beforeEach(() => {
	useTerminalStore.setState({ bySession: {}, tabs: [], suspended: {}, resuming: {} });
});

describe('resumeSuspended (issue #10)', () => {
	it('focus_on_a_suspended_tab_spawns_once', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-1', agent: 'claude', slot: 1 });
		suspendedScreen('s1');

		const first = resumeSuspended('s1', 'p1', '/p');
		const second = resumeSuspended('s1', 'p1', '/p');

		expect(await first).toBe('pty-1');
		expect(await second).toBe('pty-1');
		expect(cmd.terminalSpawn).toHaveBeenCalledTimes(1);
		expect(useTerminalStore.getState().suspended.s1).toBeUndefined();
		// Live now, so a third call is not a resume either.
		expect(await resumeSuspended('s1', 'p1', '/p')).toBe('pty-1');
		expect(cmd.terminalSpawn).toHaveBeenCalledTimes(1);
	});

	it('keys_typed_while_resuming_are_delivered_once', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-2', agent: 'claude', slot: 1 });
		const { old } = suspendedScreen('s2');

		const resumed = resumeSuspended('s2', 'p1', '/p');
		expect(useTerminalStore.getState().resuming.s2).toBe(true);
		old.term.input('ab');
		old.term.input('c');
		await resumed;
		await tick();
		// The agent is up but not ready: the keys wait.
		expect(core.write).not.toHaveBeenCalled();

		useTerminalStore.getState().setStatus('pty-2', 'waiting_input');
		expect(core.write).toHaveBeenCalledTimes(1);
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('abc'));
		expect(useTerminalStore.getState().resuming.s2).toBeUndefined();

		// Once: the next turn's prompt sends nothing again.
		useTerminalStore.getState().setStatus('pty-2', 'working');
		useTerminalStore.getState().setStatus('pty-2', 'waiting_input');
		expect(core.write).toHaveBeenCalledTimes(1);
	});

	it('the_old_screen_stays_until_first_output', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-3', agent: 'claude', slot: 1 });
		const { container, old } = suspendedScreen('s3');

		await resumeSuspended('s3', 'p1', '/p');
		await tick();
		const next = resumedHost(container);
		expect(old.term.disposed).toBe(false);
		expect(old.host.style.visibility).not.toBe('hidden');
		expect(next.style.visibility).toBe('hidden');

		outputs.get('pty-3')?.(encoder.encode('resumed'));

		expect(old.term.disposed).toBe(true);
		expect(old.host.parentElement).toBeNull();
		expect(next.style.visibility).toBe('');
		expect(next.parentElement).toBe(container);
	});

	it('a_failed_resume_clears_suspended_and_does_not_retry', async () => {
		vi.mocked(cmd.terminalSpawn).mockRejectedValue({
			kind: 'NotFound',
			message: 'claude CLI not found',
		});
		const { container, old } = suspendedScreen('s4');

		await expect(resumeSuspended('s4', 'p1', '/p')).rejects.toMatchObject({ kind: 'NotFound' });
		await tick();

		expect(useTerminalStore.getState().suspended.s4).toBeUndefined();
		expect(useTerminalStore.getState().resuming.s4).toBeUndefined();
		// The error is on the screen that stayed, and the new terminal is gone.
		expect(old.term.disposed).toBe(false);
		expect(old.term.written.join('')).toContain('claude CLI not found');
		expect(resumedHost(container).parentElement).toBeNull();
		expect(cmd.terminalSpawn).toHaveBeenCalledTimes(1);
	});

	it('a click on a suspended tab keeps its screen for the resume', () => {
		const { old } = suspendedScreen('s5');

		restartSession('s5');

		expect(old.term.disposed).toBe(false);
		expect(useTerminalStore.getState().restartEpoch.s5).toBeUndefined();
	});
});
