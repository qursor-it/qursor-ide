/**
 * When quitting or restarting asks first, and what it says (ADR-0020).
 *
 * **The trigger is an agent at work, not a process being alive.** Until
 * 2026-08-21 both surfaces asked whenever any PTY existed, which meant the app
 * stopped you on the way out to warn about sessions that had finished hours
 * earlier — the same complaint F10 fixed for closing one session, on the two
 * gestures F10 did not cover. `needsCloseConfirm` in
 * `components/dialog/CloseSessionConfirm` is that rule; this is its pair.
 *
 * **Since ADR-0130 the quit asks about live agent sessions, not working ones**
 * (Rust decides; on Windows it also offers to leave them running). The restart
 * asks about them too, but loses less: updating suspends every Claude session
 * and stops the rest (`restartSentence`), so only a turn in progress is lost.
 *
 * Shared between the quit guard and the updater's restart because they are one
 * decision made at two doors. They already drifted once — the restart badge
 * shipped with no confirmation at all until 2026-08-17 — and two copies of a
 * rule about losing work is exactly the thing to only own once.
 */

/** The two counts every caller has: live PTYs, and how many are working. */
export interface LiveCounts {
	/** PTYs that will be terminated. */
	live: number;
	/** PTYs with Claude working in them right now. */
	working: number;
}

/**
 * Whether the updater's restart should stop and ask: whenever an agent session
 * is live, working or not, because updating stops every one of them (the quit
 * itself is asked by Rust, which can also leave them running).
 *
 * Not configurable, unlike closing a single session: this one is about losing
 * every live session at once, and ADR-0005's "mandatory" survives intact for
 * the case it was written about.
 */
export function needsQuitConfirm({ live }: LiveCounts): boolean {
	return live > 0;
}

/**
 * The restart dialog's body: Claude sessions come back in the new version,
 * everything else stops, and a working session loses the turn it is on.
 */
export function restartSentence(version: string, working: number): string {
	const ready = `Qursor IDE ${version} is ready. Claude sessions pause and resume when you return to their tab; shells and other agents stop.`;
	if (working === 0) return ready;
	const sessions = working === 1 ? '1 session is' : `${working} sessions are`;
	return `${ready} ${sessions} working and will be interrupted.`;
}

/** The verb the dialog is about. The restart says its own sentence since
 *  ADR-0130. Not exported: callers pass the literal, and an alias nothing
 *  imports is what knip is for. */
type QuitAct = 'Quitting';

/**
 * The sentence when qursor-core did not answer: what is working is unknown, so
 * only what is live — and so what dies — is said.
 */
export function staleQuitSentence(live: number): string {
	const sessions = live === 1 ? '1 session' : `${live} sessions`;
	return `qursor-core is not answering — ${sessions} may still be running. Quitting terminates ${live === 1 ? 'it' : 'them'} — work in progress may be lost.`;
}

/**
 * What is at risk, in one sentence: what is working, and what dies.
 *
 * Two shapes rather than one, because when every live session is working the
 * "of N" clause restates the number it just gave — and a dialog that says
 * "1 of 1" reads as a placeholder somebody forgot to finish.
 */
export function quitConfirmSentence({ live, working }: LiveCounts, act: QuitAct): string {
	// The quit asks about live agents, not working ones, so nothing may be working.
	if (working === 0) {
		return `${act} terminates ${live === 1 ? 'the 1 live session' : `all ${live} live sessions`}.`;
	}
	// Any agent: `working_count` counts every agent PTY, Codex's too (F30).
	const who = working === 1 ? 'An agent is' : 'Agents are';
	if (working >= live) {
		const sessions = working === 1 ? '1 session' : `${working} sessions`;
		return `${who} working in ${sessions}. ${act} terminates ${working === 1 ? 'it' : 'them'} — work in progress is lost.`;
	}
	return `${who} working in ${working} of ${live} live sessions. ${act} terminates all ${live} — work in progress is lost.`;
}

/**
 * The quit dialog on Windows, where the core can outlive the app: how many agent
 * sessions are open, and the two ways out. Shells and SSH tabs are not counted,
 * but they follow the choice: left running or stopped with the agents. `stale`:
 * qursor-core did not answer, so the count is the last one heard.
 */
export function keepOrStopSentence(agents: number, stale: boolean): string {
	const one = agents === 1;
	const sessions = one ? '1 agent session' : `${agents} agent sessions`;
	const open = stale
		? `qursor-core is not answering — ${sessions} may still be open.`
		: `${sessions} ${one ? 'is' : 'are'} still open.`;
	const ask = one
		? 'Leave it running in the background, or stop it?'
		: 'Leave them running in the background, or stop them all?';
	return `${open} ${ask} Stop all also ends footer shells and SSH tabs, and cannot be undone.`;
}
