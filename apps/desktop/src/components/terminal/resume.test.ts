import {
	attachStream,
	disposeTerminal,
	getOrCreateTerm,
	pressKey,
	restartSession,
	resumeSuspended,
	sendToSession,
} from '@components/terminal/Terminal';
import { cmd } from '@lib/tauri';
import { markLiveAdopted, useTerminalStore } from '@store/terminalStore';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The resume path under node: an xterm and a DOM element are faked down to what
// the pool touches, and the core client and the spawn command are mocks.
const { FakeTerm, core, outputs, terms } = vi.hoisted(() => {
	class FakeTerm {
		cols = 80;
		rows = 24;
		options = {};
		written: string[] = [];
		disposals = 0;
		get disposed() {
			return this.disposals > 0;
		}
		constructor() {
			terms.push(this);
		}
		private dataListeners = new Set<(d: string) => void>();
		private parsedListeners = new Set<() => void>();
		private keyListeners = new Set<() => void>();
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
		onKey(cb: () => void) {
			this.keyListeners.add(cb);
			return { dispose: () => this.keyListeners.delete(cb) };
		}
		onWriteParsed(cb: () => void) {
			this.parsedListeners.add(cb);
			return { dispose: () => this.parsedListeners.delete(cb) };
		}
		write(data: string | Uint8Array) {
			this.written.push(typeof data === 'string' ? data : new TextDecoder().decode(data));
			for (const cb of this.parsedListeners) cb();
		}
		/** Data with no keystroke behind it — a paste, or xterm's own reply to a
		 *  query the agent sent: only `onData` hears it. */
		input(data: string) {
			for (const cb of this.dataListeners) cb(data);
		}
		paste(data: string) {
			this.input(data);
		}
		/** What a keystroke does: `onKey`, then the same data to `onData`. */
		type(data: string) {
			for (const cb of this.keyListeners) cb();
			this.input(data);
		}
		dispose() {
			this.disposals++;
		}
		/** One line holding what was written so far, where a chunk that opens
		 *  with an escape (modes, a title) draws nothing. */
		get buffer() {
			const text = this.written.filter((w) => !w.startsWith('\x1b')).join('');
			return {
				active: {
					viewportY: 0,
					getLine: (y: number) => (y === 0 ? { translateToString: () => text } : undefined),
				},
			};
		}
	}
	/** Every xterm built, in order — the last is the one a resume just made. */
	const terms: FakeTerm[] = [];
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
	return { FakeTerm, core, outputs, terms };
});

const updating = vi.hoisted(() => ({ on: false }));
vi.mock('@hooks/useUpdater', () => ({ isUpdating: () => updating.on }));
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
	/** Run the listeners for a DOM event, as the browser would. */
	fire(type: string): void;
	parentElement: FakeEl | null;
	children: FakeEl[];
	appendChild(child: FakeEl): FakeEl;
	remove(): void;
}

function el(): FakeEl {
	const listeners = new Map<string, Set<(event: object) => void>>();
	const e: FakeEl = {
		style: {},
		fire(type) {
			for (const cb of listeners.get(type) ?? []) cb({ clipboardData: null });
		},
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
		addEventListener(type: string, cb: (event: object) => void) {
			listeners.set(type, (listeners.get(type) ?? new Set()).add(cb));
		},
		removeEventListener(type: string, cb: (event: object) => void) {
			listeners.get(type)?.delete(cb);
		},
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
	updating.on = false;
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

	it('focus_reports_from_the_old_screen_are_not_held', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-f', agent: 'claude', slot: 1 });
		const { old } = suspendedScreen('sf');

		const resumed = resumeSuspended('sf', 'p1', '/p');
		old.term.input('\x1b[O');
		old.term.input('a');
		old.term.input('\x1b[I');
		await resumed;
		await tick();

		useTerminalStore.getState().setStatus('pty-f', 'waiting_input');
		expect(core.write).toHaveBeenCalledTimes(1);
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('a'));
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

	it('output_that_draws_nothing_does_not_swap_the_screens', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-12', agent: 'claude', slot: 1 });
		const { container, old } = suspendedScreen('s12');

		await resumeSuspended('s12', 'p1', '/p');
		await tick();
		const next = resumedHost(container);
		// Bracketed paste on and a window title, as a TUI opens: nothing drawn.
		outputs.get('pty-12')?.(encoder.encode('\x1b[?2004h\x1b]0;claude\x07'));
		expect(old.term.disposed).toBe(false);
		expect(next.style.visibility).toBe('hidden');

		outputs.get('pty-12')?.(encoder.encode('resumed'));
		expect(old.term.disposed).toBe(true);
		expect(next.style.visibility).toBe('');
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

	it('a_resume_the_core_refuses_for_an_update_writes_nothing', async () => {
		vi.mocked(cmd.terminalSpawn).mockRejectedValue({
			kind: 'Conflict',
			message: 'qursor-core is stopping for an update',
		});
		updating.on = true;
		const { old } = suspendedScreen('s4u');

		await expect(resumeSuspended('s4u', 'p1', '/p')).rejects.toMatchObject({ kind: 'Conflict' });
		await tick();

		// The app is about to relaunch into a version that resumes it.
		expect(old.term.written.join('')).not.toContain('stopping for an update');
	});

	it('keys_typed_after_the_new_screen_is_up_go_straight_through', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-7', agent: 'claude', slot: 1 });
		suspendedScreen('s7');

		await resumeSuspended('s7', 'p1', '/p');
		await tick();
		const next = terms[terms.length - 1];
		outputs.get('pty-7')?.(encoder.encode('resumed'));
		// Nothing was held, so nothing is pending: the mark goes with the swap.
		expect(useTerminalStore.getState().resuming.s7).toBeUndefined();

		next.type('z');
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('z'));
	});

	it('an_exit_before_ready_drops_the_held_keys_and_the_mark', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-8', agent: 'claude', slot: 1 });
		const { old } = suspendedScreen('s8');

		await resumeSuspended('s8', 'p1', '/p');
		await tick();
		old.term.input('q');
		useTerminalStore.getState().removeByTerminal('pty-8');

		expect(useTerminalStore.getState().resuming.s8).toBeUndefined();
		old.term.input('r');
		expect(core.write).not.toHaveBeenCalled();
	});

	it('an_exit_before_any_output_keeps_the_old_screen', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-13', agent: 'claude', slot: 1 });
		const { container, old } = suspendedScreen('s13');

		await resumeSuspended('s13', 'p1', '/p');
		await tick();
		const next = resumedHost(container);
		useTerminalStore.getState().removeByTerminal('pty-13');
		// What `attachStream` writes into the new screen on the exit.
		outputs.get('pty-13')?.(encoder.encode('\r\n[process exited: 1]\r\n'));

		expect(useTerminalStore.getState().resuming.s13).toBeUndefined();
		expect(old.term.disposed).toBe(false);
		expect(old.host.style.visibility).not.toBe('hidden');
		expect(next.style.visibility).toBe('hidden');
		// A restart from the stopped tab disposes both.
		restartSession('s13');
		expect(old.term.disposed).toBe(true);
	});

	it('a_second_suspend_and_resume_of_the_same_session_runs_once', async () => {
		vi.mocked(cmd.terminalSpawn)
			.mockResolvedValueOnce({ id: 'pty-6a', agent: 'claude', slot: 1 })
			.mockResolvedValueOnce({ id: 'pty-6b', agent: 'claude', slot: 1 });
		suspendedScreen('s6');
		await resumeSuspended('s6', 'p1', '/p');
		await tick();
		const first = terms[terms.length - 1];
		outputs.get('pty-6a')?.(encoder.encode('resumed'));
		useTerminalStore.getState().setStatus('pty-6a', 'waiting_input');

		// Idle again: the core suspends it, and it comes back a second time.
		useTerminalStore.getState().removeByTerminal('pty-6a');
		useTerminalStore.getState().markSuspended('s6');
		const again = resumeSuspended('s6', 'p1', '/p');
		first.input('x');
		first.input('y');
		await again;
		await tick();
		outputs.get('pty-6b')?.(encoder.encode('resumed again'));

		expect(first.disposals).toBe(1);
		expect(useTerminalStore.getState().resuming.s6).toBe(true);
		useTerminalStore.getState().setStatus('pty-6b', 'waiting_input');
		expect(core.write).toHaveBeenCalledTimes(1);
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('xy'));
		expect(useTerminalStore.getState().resuming.s6).toBeUndefined();
	});

	it('a_key_on_the_new_screen_drops_keys_held_for_a_missed_prompt', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-9', agent: 'claude', slot: 1 });
		const { old } = suspendedScreen('s9');

		await resumeSuspended('s9', 'p1', '/p');
		await tick();
		const next = terms[terms.length - 1];
		old.term.input('ab');
		outputs.get('pty-9')?.(encoder.encode('a dialog, no prompt'));
		expect(useTerminalStore.getState().resuming.s9).toBe(true);

		next.type('c');
		expect(core.write).toHaveBeenCalledTimes(1);
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('c'));
		expect(useTerminalStore.getState().resuming.s9).toBeUndefined();

		useTerminalStore.getState().setStatus('pty-9', 'waiting_input');
		expect(core.write).toHaveBeenCalledTimes(1);
	});

	it.each([
		['a paste', (next: FakeEl) => next.fire('paste')],
		['an IME composition', (next: FakeEl) => next.fire('compositionend')],
		['a quick reply', (_: FakeEl, id: string) => pressKey(id, '1')],
		['a message sent to the session', (_: FakeEl, id: string) => sendToSession(id, 'go', false)],
	])('%s_on_the_new_screen_drops_keys_held_for_a_missed_prompt', async (how, act) => {
		const id = `s14 ${how}`;
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: `pty ${how}`, agent: 'claude', slot: 1 });
		const { container, old } = suspendedScreen(id);

		await resumeSuspended(id, 'p1', '/p');
		await tick();
		old.term.input('ab');
		outputs.get(`pty ${how}`)?.(encoder.encode('a dialog, no prompt'));
		expect(useTerminalStore.getState().resuming[id]).toBe(true);

		act(resumedHost(container), id);
		expect(useTerminalStore.getState().resuming[id]).toBeUndefined();
		core.write.mockClear();
		useTerminalStore.getState().setStatus(`pty ${how}`, 'waiting_input');
		expect(core.write).not.toHaveBeenCalled();
	});

	it('the_agents_own_terminal_replies_do_not_drop_held_keys', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-11', agent: 'claude', slot: 1 });
		const { old } = suspendedScreen('s11');

		await resumeSuspended('s11', 'p1', '/p');
		await tick();
		const next = terms[terms.length - 1];
		old.term.type('ab');
		outputs.get('pty-11')?.(encoder.encode('resumed'));
		// Device attributes and a focus-in report, as Claude Code's startup draws.
		next.input('\x1b[?1;2c');
		next.input('\x1b[I');
		expect(useTerminalStore.getState().resuming.s11).toBe(true);
		core.write.mockClear();

		useTerminalStore.getState().setStatus('pty-11', 'waiting_input');
		expect(core.write).toHaveBeenCalledTimes(1);
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('ab'));
	});

	it('held_keys_wait_for_the_stream_when_the_prompt_comes_first', async () => {
		vi.mocked(cmd.terminalSpawn).mockResolvedValue({ id: 'pty-10', agent: 'claude', slot: 1 });
		let streamUp: () => void = () => undefined;
		core.attach.mockImplementationOnce(
			(id, onOutput) =>
				new Promise((resolve) => {
					outputs.set(id, onOutput);
					streamUp = () => resolve({ slot: 7, detach: () => undefined });
				}),
		);
		const { old } = suspendedScreen('s10');

		await resumeSuspended('s10', 'p1', '/p');
		old.term.input('ab');
		useTerminalStore.getState().setStatus('pty-10', 'waiting_input');
		expect(core.write).not.toHaveBeenCalled();

		streamUp();
		await tick();
		expect(core.write).toHaveBeenCalledTimes(1);
		expect(core.write).toHaveBeenCalledWith(7, encoder.encode('ab'));
		expect(useTerminalStore.getState().resuming.s10).toBeUndefined();
	});

	it('a click on a suspended tab keeps its screen for the resume', () => {
		const { old } = suspendedScreen('s5');

		restartSession('s5');

		expect(old.term.disposed).toBe(false);
		expect(useTerminalStore.getState().restartEpoch.s5).toBeUndefined();
	});
});

describe('attachStream', () => {
	it('a_terminal_disposed_during_its_spawn_gives_the_slot_back', async () => {
		const detach = vi.fn();
		core.attach.mockResolvedValueOnce({ slot: 3, detach });
		const entry = getOrCreateTerm('sd', el() as unknown as HTMLElement, () => undefined);
		let spawned!: (id: string) => void;
		attachStream(
			entry,
			() =>
				new Promise<string>((resolve) => {
					spawned = resolve;
				}),
			'spawn',
		);
		disposeTerminal('sd');
		spawned('pty-9');
		await tick();

		expect(core.attach).toHaveBeenLastCalledWith('pty-9', expect.any(Function), {
			snapshot: true,
		});
		expect(detach).toHaveBeenCalledTimes(1);
	});
});
