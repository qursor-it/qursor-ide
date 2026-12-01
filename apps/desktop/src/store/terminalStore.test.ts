import type { TerminalStatusDto } from '@factorai/types';
import { useTerminalStore } from '@store/terminalStore';
import { beforeEach, describe, expect, it } from 'vitest';

function dto(sessionId: string, over: Partial<TerminalStatusDto> = {}): TerminalStatusDto {
	return {
		id: `pty-${sessionId}`,
		sessionId,
		projectId: 'p1',
		status: 'waiting_input',
		lastActivity: 0,
		kind: 'agent',
		clientKey: null,
		cwd: '/tmp',
		agent: 'claude',
		...over,
	};
}

const reset = () => useTerminalStore.setState({ bySession: {}, tabs: [], restartEpoch: {} });
const ids = () => useTerminalStore.getState().tabs.map((t) => t.sessionId);

describe('adoptLive', () => {
	beforeEach(reset);

	it('files no shell into the agent map (F23, ADR-0032)', () => {
		// A shell reports `sessionId: null`, so there is no id for it to be filed
		// under. It used to carry the id of the footer it was drawn in, and
		// adopting one put its PTY over the agent's — after which this session
		// wrote into, killed and reported the status of the wrong process.
		useTerminalStore.getState().adoptLive([
			dto('s1'),
			{
				...dto('s1'),
				id: 'pty-shell',
				kind: 'shell',
				sessionId: null,
				clientKey: 'shell:1',
			},
		]);
		expect(useTerminalStore.getState().bySession.s1?.terminalId).toBe('pty-s1');
	});

	it('colours the strip from the PTYs Rust is already running, and opens no tabs', () => {
		// **Changed by F22.** Adopting used to open a tab per live PTY, on the
		// reasoning that a live session was by definition an open one. A routine's
		// session is live and deliberately tabless (ADR-0026), and this runs on
		// every reload — so adopting one would hand it a tab nobody asked for.
		// The tabs themselves are persisted and come back on their own.
		useTerminalStore.getState().adoptLive([dto('a'), dto('b')]);

		const s = useTerminalStore.getState();
		expect(ids()).toEqual([]);
		expect(s.bySession.a).toEqual({
			terminalId: 'pty-a',
			projectId: 'p1',
			status: 'waiting_input',
			// Carried from the DTO (F30): the header mark reads it after a reload.
			agent: 'claude',
		});
	});

	it('seeds a Codex attach unknown, not working (F30)', () => {
		// Rust seeds a Codex PTY `unknown` because nothing reads its title yet;
		// painting green here would claim a state nothing will confirm.
		useTerminalStore.getState().attach('c', 'pty-c', 'p1', { agent: 'codex' });
		useTerminalStore.getState().attach('k', 'pty-k', 'p1', { agent: 'claude' });
		const s = useTerminalStore.getState();
		expect(s.bySession.c?.status).toBe('unknown');
		expect(s.bySession.c?.agent).toBe('codex');
		expect(s.bySession.k?.status).toBe('working');
	});

	it('re-keys every record of an adopted session in one move (F30, ADR-0062)', () => {
		const s = useTerminalStore.getState();
		s.attach('prov', 'pty-1', 'p1', { agent: 'codex' });
		s.setLaunchAgent('prov', 'codex');
		s.setRoutineOrigin('prov', 'r1', 'Nightly', 1);
		s.rebindSession('prov', 'real');
		const after = useTerminalStore.getState();
		expect(after.bySession.prov).toBeUndefined();
		expect(after.bySession.real).toEqual({
			terminalId: 'pty-1',
			projectId: 'p1',
			status: 'unknown',
			agent: 'codex',
		});
		expect(after.tabs.map((t) => t.sessionId)).toEqual(['real']);
		expect(after.launchAgent.real).toBe('codex');
		expect(after.routineBySession.real?.routineId).toBe('r1');
		// A status event for the same PTY now lands on the adopted id.
		after.setStatus('pty-1', 'working');
		expect(useTerminalStore.getState().bySession.real?.status).toBe('working');
	});

	it('hands a launch prompt and cwd out exactly once (ADR-0078)', () => {
		useTerminalStore.getState().setLaunch('s', { prompt: 'review it', cwd: '/wt' });
		expect(useTerminalStore.getState().takeLaunch('s')).toEqual({
			prompt: 'review it',
			cwd: '/wt',
		});
		expect(useTerminalStore.getState().takeLaunch('s')).toEqual({
			prompt: undefined,
			cwd: undefined,
		});
	});

	it('hands a launch override out exactly once', () => {
		useTerminalStore.getState().setLaunchAgent('s', 'codex');
		expect(useTerminalStore.getState().takeLaunchAgent('s')).toBe('codex');
		expect(useTerminalStore.getState().takeLaunchAgent('s')).toBeUndefined();
	});

	it('keeps the real status rather than assuming working, unlike attach', () => {
		// `attach` is a spawn we just made, so `working` is a fair guess. These
		// are processes of unknown age and the backend already knows what they
		// are doing (F10) — guessing here would flash a green dot on a session
		// that has been waiting for you since before the reload.
		useTerminalStore.getState().adoptLive([dto('a', { status: 'stopped' })]);
		expect(useTerminalStore.getState().bySession.a.status).toBe('stopped');
	});

	it('merges rather than replacing, so a spawn racing the call survives', () => {
		// `terminal_list` is async and a Terminal can mount while it is in flight.
		useTerminalStore.getState().attach('new', 'pty-new', 'p2');
		useTerminalStore.getState().adoptLive([dto('old')]);

		expect(Object.keys(useTerminalStore.getState().bySession).sort()).toEqual(['new', 'old']);
		// The spawn's own tab stays; adopting adds none of its own.
		expect(ids()).toEqual(['new']);
	});

	it('is idempotent, because StrictMode invokes the effect twice', () => {
		useTerminalStore.getState().adoptLive([dto('a'), dto('b')]);
		useTerminalStore.getState().adoptLive([dto('a'), dto('b')]);
		expect(Object.keys(useTerminalStore.getState().bySession).sort()).toEqual(['a', 'b']);
		expect(ids()).toEqual([]);
	});

	it('adopts a PTY onto the tab a previous run left behind, in place', () => {
		// The reload case: the tabs rehydrate from localStorage in their dragged
		// order, and the live list arrives after. Adopting must not append a
		// second entry or move the first — and, since F22, must not add one for
		// the live session that has no tab, which is what a routine's looks like.
		useTerminalStore.setState({ tabs: [{ sessionId: 'b', projectId: 'p1' }] });
		useTerminalStore.getState().adoptLive([dto('a'), dto('b')]);
		expect(ids()).toEqual(['b']);
		expect(useTerminalStore.getState().bySession.a.terminalId).toBe('pty-a');
	});
});

describe('a routine session runs without a tab (F22)', () => {
	beforeEach(reset);

	it('attaches the PTY and opens no tab', () => {
		useTerminalStore.getState().attach('r1', 'pty-r1', 'p1', { openTab: false });
		expect(useTerminalStore.getState().bySession.r1.terminalId).toBe('pty-r1');
		expect(ids()).toEqual([]);
	});

	it('records which routine started it, for the origin icon', () => {
		useTerminalStore.getState().setRoutineOrigin('r1', 'routine-1', 'Nightly triage', 1000);
		expect(useTerminalStore.getState().routineBySession.r1).toEqual({
			routineId: 'routine-1',
			routineName: 'Nightly triage',
			startedAt: 1000,
		});
		// Repeating the same origin is a no-op, so a re-emitted fire costs no
		// render in the three lists that read this.
		const before = useTerminalStore.getState().routineBySession;
		useTerminalStore.getState().setRoutineOrigin('r1', 'routine-1', 'Nightly triage', 2000);
		expect(useTerminalStore.getState().routineBySession).toBe(before);
	});
});

describe('opening a tabless session puts it on the strip (F22)', () => {
	beforeEach(reset);

	it('adds the tab, and adding it twice does not move it', () => {
		useTerminalStore.getState().attach('r1', 'pty-r1', 'p1', { openTab: false });
		useTerminalStore.getState().attach('b', 'pty-b', 'p1');
		expect(ids()).toEqual(['b']);

		// Looking at the routine's session is what opens it.
		useTerminalStore.getState().openTab('r1', 'p1');
		expect(ids()).toEqual(['b', 'r1']);

		// Idempotent: re-mounting the route must not move a tab you dragged.
		useTerminalStore.getState().openTab('b', 'p1');
		expect(ids()).toEqual(['b', 'r1']);
	});
});

describe('a tab goes when you close it, and only then (F16)', () => {
	beforeEach(reset);

	it('keeps the tab when the process exits on its own', () => {
		useTerminalStore.getState().attach('a', 'pty-a', 'p1');
		useTerminalStore.getState().removeByTerminal('pty-a');

		// The PTY is gone; the tab is not. It is stopped, and clicking it restarts.
		expect(useTerminalStore.getState().bySession.a).toBeUndefined();
		expect(ids()).toEqual(['a']);
	});

	it('removes the tab when the session is closed', () => {
		useTerminalStore.getState().attach('a', 'pty-a', 'p1');
		useTerminalStore.getState().detach('a');

		expect(useTerminalStore.getState().bySession.a).toBeUndefined();
		expect(ids()).toEqual([]);
	});

	it('closes a stopped tab, which has no live terminal to key off', () => {
		// The path that matters for a restored tab: `detach` used to bail out
		// early when `bySession` had no entry, which would leave the × inert on
		// every tab restored from a previous run.
		useTerminalStore.setState({ tabs: [{ sessionId: 'a', projectId: 'p1' }] });
		useTerminalStore.getState().detach('a');
		expect(ids()).toEqual([]);
	});

	it('drops every tab of a project that has been removed', () => {
		useTerminalStore.getState().attach('a', 'pty-a', 'p1');
		useTerminalStore.getState().attach('b', 'pty-b', 'p2');
		useTerminalStore.getState().closeProject('p1');

		expect(ids()).toEqual(['b']);
	});
});

describe('a suspended session (issue #10)', () => {
	beforeEach(() => useTerminalStore.setState({ bySession: {}, tabs: [], suspended: {} }));

	it('marks and clears a session', () => {
		useTerminalStore.getState().markSuspended('a');
		expect(useTerminalStore.getState().suspended).toEqual({ a: true });

		useTerminalStore.getState().clearSuspended('a');
		expect(useTerminalStore.getState().suspended).toEqual({});
	});

	it('keeps the tab and the mark when its terminal exits suspended', () => {
		useTerminalStore.getState().attach('a', 'pty-a', 'p1');
		useTerminalStore.getState().removeByTerminal('pty-a');
		useTerminalStore.getState().markSuspended('a');

		expect(useTerminalStore.getState().bySession.a).toBeUndefined();
		expect(ids()).toEqual(['a']);
		expect(useTerminalStore.getState().suspended.a).toBe(true);
	});

	it('loses the mark when a live terminal attaches, by spawn or by adoption', () => {
		useTerminalStore.getState().markSuspended('a');
		useTerminalStore.getState().markSuspended('b');
		useTerminalStore.getState().attach('a', 'pty-a', 'p1');
		useTerminalStore.getState().adoptLive([dto('b')]);

		expect(useTerminalStore.getState().suspended).toEqual({});
	});

	it('does not mark a live session, as a late boot answer would', () => {
		useTerminalStore.getState().attach('a', 'pty-a', 'p1');
		useTerminalStore.getState().markSuspended('a');

		expect(useTerminalStore.getState().suspended).toEqual({});
	});
});

describe('restartEpoch', () => {
	beforeEach(reset);

	it('bumps per session, so one restart does not remount the others', () => {
		useTerminalStore.getState().requestRestart('a');
		useTerminalStore.getState().requestRestart('a');

		expect(useTerminalStore.getState().restartEpoch).toEqual({ a: 2 });
	});
});

describe('a delegate is disposable (F50, ADR-0126)', () => {
	beforeEach(() => {
		reset();
		useTerminalStore.setState({ delegates: {} });
	});

	it('keeps its tab out of what is persisted, under its adopted id too', () => {
		const store = useTerminalStore.getState();
		store.attach('parent', 'pty-p', 'p1', { agent: 'claude' });
		store.attach('child', 'pty-c', 'p1', { agent: 'claude' });
		store.markDelegate('child');
		useTerminalStore.getState().rebindSession('child', 'adopted-child');
		const persisted = useTerminalStore.persist
			.getOptions()
			.partialize?.(useTerminalStore.getState()) as { tabs: { sessionId: string }[] };
		expect(ids()).toEqual(['parent', 'adopted-child']);
		expect(persisted.tabs.map((t) => t.sessionId)).toEqual(['parent']);
	});
});
