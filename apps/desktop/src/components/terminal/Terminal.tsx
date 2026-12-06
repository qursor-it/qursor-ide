import { SearchAddon } from '@xterm/addon-search';
import { UnicodeGraphemesAddon } from '@xterm/addon-unicode-graphemes';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal as XTerm } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { useEffect, useRef } from 'react';
import { createFileLinkProvider } from '@components/terminal/fileLinkProvider';
import { documentXtermTheme } from '@components/terminal/themes';
import { activateFileLink, fileLinkContext } from '@components/terminal/fileLinkWiring';
import { useFileLinks } from '@hooks/useFileLinks';
import { isUpdating } from '@hooks/useUpdater';
import type { AgentSessionStartEvent, RoutineFireEvent, TerminalExitEvent } from '@factorai/types';
import { matchesKeyboardEvent } from '@tanstack/react-hotkeys';
import { coreClient } from '@lib/core/client';
import {
	claudeImagePasteInput,
	isImageOnlyPaste,
	isWindowsPasteChord,
} from '@lib/claudeImagePaste';
import { formatDroppedPaths, toCssPoint } from '@lib/droppedPaths';
import { formatError, isAppError } from '@lib/errors';
import { isPanelDragging, onPanelDragEnd } from '@lib/panelDrag';
import { hotkeysOverTerminal, mergeKeymap } from '@lib/keymap';
import { cmd, copyText, type DragDropEvent, events, openExternally } from '@lib/tauri';
import { isMacOS, isWindows } from '@lib/platform';
import { currentTheme, onThemeChange } from '@lib/theme';
import { terminalOptions } from '@lib/monoFont';
import { useAttentionStore } from '@store/attentionStore';
import { useGitModeStore } from '@store/gitModeStore';
import { currentPrefs, usePrefsStore } from '@store/prefsStore';
import { liveAdopted, useTerminalStore } from '@store/terminalStore';
import { useUpdaterStore } from '@store/updaterStore';

/**
 * What a click on a URL in the terminal does (specs/05-features.md F5).
 *
 * `WebLinksAddon`'s default handler is `window.open`, which a Tauri webview has
 * no use for: nothing happens, or the page navigates away from the app. It has
 * to go through the shell plugin (`shell:allow-open`, whose scope regex is
 * guarded by `tests/shell_open_scope.rs`).
 *
 * **Modifier-click, not plain click.** That is the terminal convention, and
 * Claude Code is a TUI: a bare click lands on interactive output often enough
 * that opening a browser on one would be an ambush.
 *
 * **Both kinds of link come through here** — see `linkHandler` at the terminal's
 * construction for why that took a second wiring, and what it cost not to have
 * it.
 *
 * Exported so the gate is testable — the addon itself can't be driven from the
 * browser-only test lane.
 */
export function onLinkActivated(
	event: MouseEvent,
	uri: string,
	open: (uri: string) => void = openExternally,
): void {
	if (!event.ctrlKey && !event.metaKey) return;
	open(uri);
}

/**
 * xterm's `ILinkHandler` for **OSC 8** hyperlinks — a link the program declared,
 * rather than one `WebLinksAddon` found by regex. The two paths are separate in
 * xterm and this one has to be wired explicitly; see the note at the terminal's
 * construction for what leaving it unset did.
 *
 * Deliberately the *same* gate as a regex link: two kinds of link in one
 * terminal behaving differently would be worse than either rule on its own, and
 * the ambush argument does not weaken just because the program marked the text.
 *
 * A factory so a test can inject `open`, matching `onLinkActivated`.
 */
export function createOscLinkHandler(open: (uri: string) => void = openExternally): {
	activate: (event: MouseEvent, uri: string) => void;
} {
	return { activate: (event, uri) => onLinkActivated(event, uri, open) };
}

// ── Sizing the grid ────────────────────────────────────────────────────────
//
// **This replaces `@xterm/addon-fit`, which reserved 14px we never used.** That
// addon computes `available = parentWidth - padding -
// (options.overviewRuler?.width || 14)`, holding a gutter open for the overview
// ruler — the minimap decorations can be drawn into. We register no decorations
// and never set `overviewRulerWidth`, so nothing is ever drawn there.
//
// It cannot be turned off. xterm 5.5.0 spells that option `overviewRulerWidth`,
// a flat number on `ITerminalOptions`; the nested `overviewRuler.width` the
// addon reads belongs to a later core and is always `undefined` here, so `|| 14`
// fires every time. Setting it to `0` would not help either — `0 || 14` is 14.
// The addon declares no peer range, so nothing flagged the pairing.
//
// Downgrading is not the way out: addon-fit 0.10.0 subtracts the scrollbar
// instead, read from xterm's own viewport, which ends `|| 15` — so a hidden
// scrollbar measures 0 and falls back to 15. Both versions insist on a gutter.
//
// The cost was about two columns of every terminal on every platform, and a
// visible strip of dead background down the right of the session. With the
// scrollbar gone (see the desktop app's stylesheet) nothing overlays that strip
// any more, so it is simply the terminal's to use.

/** xterm's own floor: below this the renderer has no grid to draw into. */
const MIN_COLS = 2;
const MIN_ROWS = 1;

/**
 * The grid that exactly fills `host`, reserving nothing.
 *
 * Pure, and exported, because the arithmetic is the whole point of the change
 * above — a regression here is two silently-lost columns, which is precisely the
 * kind of thing that survives a screenshot.
 *
 * Returns `null` rather than a guess when it has nothing to measure: a detached
 * or not-yet-rendered terminal reports zero, and `floor(x / 0)` is `Infinity`.
 * Callers leave the size alone and the next fit corrects it.
 */
export function proposeGeometry(
	hostWidth: number,
	hostHeight: number,
	cellWidth: number,
	cellHeight: number,
): { cols: number; rows: number } | null {
	if (!(cellWidth > 0) || !(cellHeight > 0)) return null;
	if (!(hostWidth > 0) || !(hostHeight > 0)) return null;
	return {
		cols: Math.max(MIN_COLS, Math.floor(hostWidth / cellWidth)),
		rows: Math.max(MIN_ROWS, Math.floor(hostHeight / cellHeight)),
	};
}

/** The `.xterm-screen` box, and the grid it is drawn at. */
export interface ScreenReading {
	width: number;
	height: number;
	cols: number;
	rows: number;
}

/**
 * Which grid the screen's box is drawn at — **not always the terminal's**
 * (PERF-31, `specs/10-performance.md`).
 *
 * A terminal off screen is paused, and a paused xterm defers its renderer's
 * resize to an idle task (`RenderService.handleResize`): `cols` and `rows`
 * change at once, the screen keeps its old box until the task runs or the
 * terminal is seen again. Coming back to a session is exactly that window — the
 * mount fits while the `IntersectionObserver` has not yet reported the host
 * visible, then fits again on the next frame, the next tick and the first
 * `ResizeObserver` callback. Dividing the stale box by the *new* grid gave a
 * smaller cell each time, so each fit proposed more columns than the last: 80
 * became 5120 in six fits, and the resize that reflowed 10,000 lines of
 * scrollback at that width failed with `Array buffer allocation failed`.
 *
 * So a box that has not changed since the last reading still belongs to the
 * grid that reading had, and only a box that moved is read against the current
 * grid — the renderer only ever redraws at the latest one, because the deferred
 * task keeps the last resize alone. Each axis on its own, since a resize can
 * change one and not the other. With no earlier reading the screen is the
 * terminal's: it was built at that grid and nothing has resized it yet.
 */
export function readScreen(
	rect: { width: number; height: number },
	grid: { cols: number; rows: number },
	last: ScreenReading | undefined,
): ScreenReading {
	return {
		width: rect.width,
		height: rect.height,
		cols: last && rect.width === last.width ? last.cols : grid.cols,
		rows: last && rect.height === last.height ? last.rows : grid.rows,
	};
}

/**
 * Resize the terminal to its host — the same contract `fit()` had, so callers
 * still never compute cols/rows or talk to the PTY themselves (`onResize`
 * forwards the result).
 *
 * **Cell metrics come from what the renderer actually drew**, not from
 * `_core._renderService`: `.xterm-screen` is exactly `cols x rows` cells, so
 * dividing its box by the grid it is drawn at gives the cell size through
 * public API alone — which grid that is, is `readScreen`'s question. It also
 * self-corrects — when "JetBrains Mono" finishes loading and every glyph
 * changes width, the next fit sees the new number with nothing to invalidate.
 *
 * No `_renderService.clear()` before the resize, which is the one thing the
 * addon did that this drops. That guards against stale glyphs left in a canvas;
 * we run the DOM renderer deliberately (see the WebGL note at construction),
 * whose rows are re-rendered elements rather than a painted surface.
 */
export function fitToHost(entry: PooledTerm): void {
	const { term, host } = entry;
	const screen = host.querySelector('.xterm-screen');
	if (!(screen instanceof HTMLElement)) return;

	const reading = readScreen(screen.getBoundingClientRect(), term, entry.screen);
	entry.screen = reading;
	const next = proposeGeometry(
		host.clientWidth,
		host.clientHeight,
		reading.width / reading.cols,
		reading.height / reading.rows,
	);
	if (!next) return;
	if (next.cols !== term.cols || next.rows !== term.rows) term.resize(next.cols, next.rows);
}

// ── Persistent xterm pool ──────────────────────────────────────────────────
//
// One xterm instance per session, kept alive for the app's lifetime (or until
// `disposeTerminal`). The component never disposes the xterm. This is what
// makes reopening a session show its full scrollback: the terminal keeps its
// buffer AND keeps consuming PTY output via listeners even while it isn't on
// screen. Recreating xterm on every navigation (the old approach) showed an
// empty pane because a fresh terminal can't replay a live PTY's history.
//
// **Every pooled host stays in the document once it has been shown, stacked in
// the pane; switching session toggles `visibility`, it does not reparent.**
// That is a bug fix, not a tidy-up — see `showOnly` for the macOS report it
// came from and for what detaching cost even where the wheel kept working.
//
// Terminals are NEVER killed on unmount — they live in `terminalStore` and are
// torn down only by `kill_all()` on quit (ADR-0005) or an explicit restart.

export interface PooledTerm {
	host: HTMLDivElement;
	term: XTerm;
	cleanup: Array<() => void>;
	/** Set once `attachPty` has run, so the spawn + output listeners are wired
	 *  exactly once per pooled terminal. */
	ptyAttached: boolean;
	/** `disposeTerminal` has thrown this xterm away.
	 *
	 *  A spawn is async and a dispose is not, so the two race: a restart, or a
	 *  click on a dead shell chip (F23), can dispose a terminal whose
	 *  `shell_spawn` is still in flight — and the `.then` would then write into a
	 *  disposed xterm, which surfaces as
	 *  `undefined is not an object (evaluating 'this._renderer.value.dimensions')`
	 *  from xterm's own viewport. Checked after every await in `attachStream`. */
	disposed: boolean;
	/** This terminal's byte stream from qursor-core, once `attachStream` has
	 *  attached it. Keystrokes and resizes go out on its slot. */
	stream?: { readonly slot: number; detach(): void };
	/** Which PTY this terminal's keystrokes and resizes go to, read at call time
	 *  rather than captured.
	 *
	 *  A function because the id changes underneath a pooled xterm — a restart
	 *  gives a session a new PTY, and a dead shell chip respawns into one (F23) —
	 *  and because the two kinds read it from different stores. */
	terminalId: () => string | undefined;
	/** The last `.xterm-screen` reading `fitToHost` took, which is what tells a
	 *  screen that has not caught up with a resize from one that has (see
	 *  `readScreen`). Absent until the first fit. */
	screen?: ScreenReading;
	/** The WebGL renderer, while this terminal is the one on screen (PERF-19).
	 *  Absent on the DOM renderer, which is every hidden terminal and every
	 *  terminal off Windows. */
	gpu?: { dispose: () => void };
	/** Whether this terminal should be on the GPU right now. Read when the
	 *  addon's chunk lands, which can be after the terminal was hidden again. */
	wantsGpu?: boolean;
	/** The core this terminal lives on: absent is the local one, else a saved
	 *  server's id whose own core runs it (F51). */
	hostId?: string;
	/** Keys typed into this screen while its session resumes behind it (issue
	 *  #10), sent once the resumed agent is ready (`resumeSuspended`). Absent
	 *  on every terminal that is not an old screen waiting for its successor. */
	held?: string;
	/** Told of input a person sent into this screen through the app rather than
	 *  its keyboard — a quick reply, a message, dropped paths — while a resume
	 *  holds keys for it (`resumeSuspended`). */
	userInput?: () => void;
}

// ── GPU rendering on Windows (PERF-19) ─────────────────────────────────────
//
// xterm's DOM renderer redraws a row by rebuilding its elements, and Claude
// Code redraws its whole screen often — every streamed token, every spinner
// frame — so busy output was mostly layout. WebGL draws the grid on the GPU.
//
// **Windows only.** WebGL was left out because it crashed WebKitGTK on one
// Linux setup, and WKWebView is unmeasured (`specs/10-performance.md` P8).
// WebView2 is Chromium, where xterm's WebGL renderer is what VS Code's own
// terminal runs on.
//
// **Only the terminal on screen holds a context.** Chromium caps live WebGL
// contexts at about sixteen and drops the oldest past that, and a hidden
// terminal is paused anyway (PERF-04), so the addon is loaded on show and
// disposed on hide, which hands the terminal back to the DOM renderer without
// touching the xterm or its buffer. A lost context does the same, and the next
// show tries again; an addon that cannot be built at all turns this off for
// the rest of the run.
//
// The addon is its own chunk, so no other platform downloads or parses it.

let webglModule: Promise<typeof import('@xterm/addon-webgl')> | undefined;
let webglUnavailable = false;

function setGpuRenderer(entry: PooledTerm, on: boolean): void {
	entry.wantsGpu = on;
	if (!on) {
		entry.gpu?.dispose();
		entry.gpu = undefined;
		return;
	}
	if (entry.gpu || webglUnavailable || !isWindows()) return;
	webglModule ??= import('@xterm/addon-webgl');
	webglModule
		.then(({ WebglAddon }) => {
			if (!entry.wantsGpu || entry.gpu || entry.disposed || webglUnavailable) return;
			const addon = new WebglAddon();
			addon.onContextLoss(() => {
				addon.dispose();
				if (entry.gpu === addon) entry.gpu = undefined;
			});
			entry.term.loadAddon(addon);
			entry.gpu = addon;
			// The GPU grid rounds its cell to device pixels where the DOM one did
			// not, so the same box can hold a column more or less.
			fitToHost(entry);
		})
		.catch((e) => {
			webglUnavailable = true;
			console.warn('WebGL renderer unavailable; staying on the DOM renderer', e);
		});
}

/** Take the GPU renderer back from a terminal that is leaving the screen —
 *  what a pane's teardown calls beside hiding its host. */
export function releaseGpuRenderer(entry: PooledTerm): void {
	setGpuRenderer(entry, false);
}

/** Keyed by session id for an agent, and by a `shell:<uuid>` for a footer shell
 *  (F23). Two key spaces in one map because everything below this line is about
 *  an xterm and a host element, and neither cares which it is; the prefix is
 *  what keeps them from ever colliding. */
const pool = new Map<string, PooledTerm>();

// A theme switch repaints every pooled terminal, hidden ones included: they are
// kept alive across session switches, so a terminal skipped now would show the
// old palette the next time its tab is picked. Module-lifetime, like the pool.
onThemeChange((theme) => {
	const next = documentXtermTheme(theme);
	for (const entry of pool.values()) entry.term.options.theme = next;
});

// The terminal preferences apply live to every pooled terminal, hidden ones
// included, for the reason a theme switch does: a terminal skipped now would
// show the old font the next time its tab is picked. Agent and footer shells
// share the pool, so one loop covers both. A new size or font changes the cell,
// so each is refitted — which sends the PTY its new grid through `onResize`.
//
// A font change refits a second time once `document.fonts.ready` resolves: a
// family the page has not used yet loads lazily, xterm measured the fallback it
// drew meanwhile, and re-assigning `fontFamily` is what makes xterm measure the
// real glyphs. Module-lifetime, like the pool.
function terminalPrefsKey(s: ReturnType<typeof currentPrefs>): string {
	return [s.terminalFont, s.terminalFontSize, s.terminalLineHeight, s.terminalCursor].join('|');
}

function applyTerminalOptions(refit: boolean): void {
	const options = terminalOptions(currentPrefs());
	for (const entry of pool.values()) {
		const o = entry.term.options;
		if (o.fontFamily !== options.fontFamily || refit) o.fontFamily = options.fontFamily;
		o.fontSize = options.fontSize;
		o.lineHeight = options.lineHeight;
		o.cursorStyle = options.cursorStyle;
		o.cursorInactiveStyle = options.cursorInactiveStyle;
		fitToHost(entry);
	}
}

let lastTerminalPrefs = terminalPrefsKey(currentPrefs());
let lastTerminalFont = currentPrefs().terminalFont;
usePrefsStore.subscribe(() => {
	const prefs = currentPrefs();
	const key = terminalPrefsKey(prefs);
	if (key === lastTerminalPrefs) return;
	lastTerminalPrefs = key;
	const fontChanged = prefs.terminalFont !== lastTerminalFont;
	lastTerminalFont = prefs.terminalFont;
	applyTerminalOptions(false);
	if (fontChanged) void document.fonts.ready.then(() => applyTerminalOptions(true));
});

// The bundled face is a web font, so it loads lazily and the first session of a
// launch can open before it has: xterm then measured, and the WebGL renderer
// rasterised, the fallback. Loading it up front and re-assigning `fontFamily`
// when it lands makes every terminal open so far re-measure the real glyphs.
// A failed load leaves the fallback in place, which is what the stack is for.
// The unit tests import this module under node, with no document, hence the
// guard.
if (typeof document !== 'undefined' && 'fonts' in document) {
	void document.fonts
		.load(`13px "JetBrains Mono Variable"`)
		.then(() => applyTerminalOptions(true))
		.catch(() => undefined);
}

// Memoises the spawn so StrictMode's double-invoke (and any concurrent caller)
// shares ONE `terminal_spawn` rather than racing two.
const spawnInFlight = new Map<string, Promise<string>>();

/** Where a resuming session's old screen is pooled while the new one starts. */
const resumingKey = (sessionId: string) => `resuming:${sessionId}`;

/** Push a window size to the PTY, ignoring the `NotFound` a terminal that has
 *  already exited returns — a resize losing that race is not worth surfacing.
 *
 *  **Held for the length of a panel drag** (PERF-30). The grid follows the
 *  column on every frame, so the session never paints under the panel being
 *  widened, but each PTY resize makes the agent redraw its whole screen, so
 *  the PTY hears only the last size, once, when the pointer is released. */
function pushSize(entry: PooledTerm, cols: number, rows: number): void {
	if (!entry.stream || !entry.terminalId()) return;
	if (isPanelDragging()) {
		heldSizes.set(entry, { cols, rows });
		return;
	}
	coreClient(entry.hostId).resize(entry.stream.slot, cols, rows);
}

const encoder = new TextEncoder();

/** The last size each PTY was given during the current drag, by terminal. */
const heldSizes = new Map<PooledTerm, { cols: number; rows: number }>();

onPanelDragEnd(() => {
	const held = [...heldSizes];
	heldSizes.clear();
	for (const [entry, { cols, rows }] of held) pushSize(entry, cols, rows);
});

/** Tell the core whether anyone is looking at this terminal: it flushes output
 *  every 16 ms to one on screen and every 100 ms otherwise (design §4). Read
 *  off the host, which `showOnly` and every teardown have just set. */
export function syncVisible(entry: PooledTerm): void {
	const id = entry.terminalId();
	if (!id) return;
	const shown =
		entry.host.style.visibility !== 'hidden' && entry.host.parentElement !== routinePane;
	coreClient(entry.hostId).setVisible(id, shown);
}

/** The PTY a session's agent is running in, or `undefined` between a restart's
 *  dispose and the next spawn. */
function agentTerminalId(sessionId: string): string | undefined {
	return useTerminalStore.getState().bySession[sessionId]?.terminalId;
}

/**
 * Show this session's pooled host and hide every other one in the same pane.
 *
 * **The terminal scrolls with the wheel straight after a tab switch, on macOS**
 * (reported 2026-08-28: the wheel did nothing over the new session's output
 * until you clicked into it, and Linux could not reproduce it).
 *
 * The strip and the session route share one pane element — switching tab
 * re-renders `SessionView` rather than remounting it — so the only thing that
 * moved was the xterm host, which the old code `removeChild`'d on unmount and
 * `appendChild`'d on mount. Measured in the browser lane: six disconnections
 * from the document per switch, every one of them a subtree that leaves the
 * document and comes back.
 *
 * That is the one thing WebKit-on-macOS treats differently from WebKitGTK.
 * Wheel events there are routed on the scrolling thread against the document's
 * *wheel event region*, which is built from the nodes that have wheel handlers
 * registered while connected; a subtree that leaves the document is dropped
 * from it. xterm's own wheel listener sits on `.xterm` inside the host, so a
 * re-inserted terminal is outside the region and the scrolling thread never
 * hands the event to the page. A click forces the main-thread hit test that
 * rebuilds it, which is exactly the workaround the report describes. Linux has
 * no scrolling thread and no region, so the same DOM churn is invisible there.
 *
 * Hiding rather than detaching also fixes two things that were wrong on every
 * platform, quietly. A detached element measures `offsetHeight` 0, and xterm's
 * `Viewport._innerRefresh` runs while output keeps arriving in the background:
 * it records that 0 as the viewport height and then tries to set `scrollTop`,
 * which a detached element ignores — leaving `_ignoreNextScrollEvent` latched
 * `true`, so the first wheel tick after you come back is swallowed. Both are
 * gone once the host keeps a real box.
 *
 * `visibility` and not `display: none`: a hidden box still has layout, which is
 * the whole point — the background terminal stays the pane's size, so it is
 * already correct when you switch to it. It is also not hit-testable and not
 * focusable, so the hidden terminals underneath cannot take a click or a
 * keystroke meant for this one.
 *
 * **And the hidden host is moved off screen as well as hidden**, which is what
 * stops a background session rendering at all (PERF-04,
 * `specs/10-performance.md`). This block used to say a hidden terminal's rows
 * were "laid out, never painted" — they were also *written*. xterm pauses its
 * renderer from an `IntersectionObserver` on the screen element, and
 * `visibility: hidden` changes nothing about where an element is, so every
 * background terminal kept rewriting its rows on every chunk of output, for as
 * many sessions as had ever been opened. A translation takes it out of the
 * viewport — so the observer reports it as not intersecting and xterm's
 * `refreshRows` becomes a flag — while leaving the layout box exactly where it
 * was, because a transform does not affect layout. `clientWidth` and
 * `clientHeight` are unchanged, so `fitToHost` still measures the pane, and the
 * host never leaves the document, so the wheel-region bug above cannot come
 * back. xterm does one full refresh of its own when the observer reports it
 * visible again.
 *
 * **Leftwards, not rightwards.** Overflow past the left edge is clipped;
 * overflow past the right would be scrollable, and would give an ancestor a
 * horizontal scrollbar for a terminal nobody can see.
 *
 * `content-visibility: hidden` would also stop the work and is still not used —
 * it zeroes descendant geometry, which is the measurement bug above coming
 * back.
 */
const OFFSCREEN = 'translateX(-200vw)';

/**
 * The terminal's copy chord (F5): `Cmd+C` on macOS; `Ctrl+C` or `Ctrl+Shift+C`
 * elsewhere.
 *
 * **Only ever asked while something is selected**, and that is what keeps a
 * bare `Ctrl+C` the interrupt the agent's prompt is waiting for: with no
 * selection it goes to the PTY untouched, and copying clears the selection, so
 * the next `Ctrl+C` interrupts. The rule Windows Terminal and VS Code's terminal
 * follow. macOS keeps `Ctrl+C` for the PTY outright, because `Cmd+C` is copy
 * there and nobody reaches for the other.
 */
export function isCopyChord(event: KeyboardEvent, mac: boolean = isMacOS()): boolean {
	if (event.key.toLowerCase() !== 'c' || event.altKey) return false;
	return mac ? event.metaKey && !event.ctrlKey && !event.shiftKey : event.ctrlKey && !event.metaKey;
}

/**
 * **`Shift+Enter` is a line break, not a submit** (specs/05-features.md F5).
 *
 * xterm encodes `Enter` and `Shift+Enter` identically, as `\r`, so Claude Code
 * cannot tell them apart and sends the prompt. A line feed is what its own
 * `Ctrl+J` sends, and Claude Code inserts it as a newline. It is also the safe
 * choice in a plain shell, where readline treats `\n` exactly like `Enter` — the
 * `ESC CR` some terminals send instead is bound to `vi-editing-mode` there.
 *
 * Matches every event type, so the `keypress` that can follow the `keydown` is
 * swallowed too rather than writing the `\r` after all.
 *
 * **Never while an IME is composing.** This handler runs before xterm's
 * `CompositionHelper`, and WebKit reports the real key with `keyCode` 229 then,
 * so taking the event would drop the pending text and write a line feed instead.
 */
export function isShiftEnter(event: KeyboardEvent): boolean {
	if (event.isComposing || event.keyCode === 229) return false;
	return (
		event.key === 'Enter' && event.shiftKey && !event.ctrlKey && !event.altKey && !event.metaKey
	);
}

export const SHIFT_ENTER_INPUT = '\n';

/**
 * Put the selection on the clipboard and clear it, so the grid shows the copy
 * happened. Through `copyText`, never the web API, which WebKitGTK refuses.
 */
function copySelection(term: XTerm): void {
	const text = term.getSelection();
	term.clearSelection();
	void copyText(text).catch((e) => console.error('terminal copy failed', e));
}

/**
 * Whether this PTY is a session's agent and that agent is Claude. A shell's id is
 * in no `bySession` record, so it answers no; an agent whose record has not
 * learned its name yet is the default one, Claude.
 */
function isClaudeTerminal(terminalId: string | undefined): boolean {
	if (!terminalId) return false;
	const session = Object.values(useTerminalStore.getState().bySession).find(
		(t) => t.terminalId === terminalId,
	);
	return session !== undefined && (session.agent ?? 'claude') === 'claude';
}

// ── Dropping files on a terminal (F5, ADR-0083) ────────────────────────────
//
// **Tauri's native drag-drop, not HTML5** (ADR-0016): the webview reports every
// drag session on the window as handled, so `drop` never reaches the page on
// macOS. The native event carries paths — which is what a terminal wants — and a
// position in physical pixels, which is how a drop finds the terminal under it.
//
// One listener for the app's lifetime, registered by the first terminal built,
// like the theme and preference subscriptions above. Nothing else listens: the
// window keeps its native file-drop for exactly this.

/** The terminal the drag is over, and so the one wearing the outline. */
let dropTarget: PooledTerm | undefined;

/** Move the outline, touching the DOM only when the target changes — `over`
 *  fires on every pointer move, and this is not worth a render. */
function setDropTarget(next: PooledTerm | undefined): void {
	if (next === dropTarget) return;
	dropTarget?.host.removeAttribute('data-drop-target');
	next?.host.setAttribute('data-drop-target', '');
	dropTarget = next;
}

/** The live terminal under a physical-pixel position, if any. A hidden host is
 *  not hit-testable (see `showOnly`), so only the one on screen can answer. */
function terminalAt(position: { x: number; y: number }): PooledTerm | undefined {
	const { x, y } = toCssPoint(position, window.devicePixelRatio);
	const el = document.elementFromPoint(x, y);
	if (!el) return undefined;
	for (const entry of pool.values()) {
		if (!entry.disposed && entry.host.contains(el)) return entry;
	}
	return undefined;
}

function onDragDrop(ev: DragDropEvent): void {
	if (ev.type === 'leave') {
		setDropTarget(undefined);
		return;
	}
	const target = terminalAt(ev.position);
	if (ev.type !== 'drop') {
		setDropTarget(target);
		return;
	}
	setDropTarget(undefined);
	// A terminal with no PTY has nowhere to send the text: a dead shell, or an
	// agent between a restart and its next spawn.
	if (!target?.terminalId()) return;
	const text = formatDroppedPaths(ev.paths, isWindows());
	if (!text) return;
	target.userInput?.();
	// `paste`, not `input`: bracketed paste applies where the program asked for
	// it, and the text leaves through `onData` like everything typed.
	target.term.paste(text);
	target.term.focus();
}

let listeningForDrops = false;

function listenForDrops(): void {
	if (listeningForDrops) return;
	listeningForDrops = true;
	events.onDragDrop(onDragDrop).catch((e) => {
		listeningForDrops = false;
		console.warn('file drop unavailable', e);
	});
}

export function showOnly(container: HTMLElement, active: PooledTerm): void {
	for (const entry of pool.values()) {
		if (entry.host.parentElement !== container) continue;
		const hidden = entry !== active;
		// Both, and each for its own reason: `visibility` keeps a hidden terminal
		// out of hit-testing and out of the focus order, the transform stops it
		// rendering.
		entry.host.style.visibility = hidden ? 'hidden' : '';
		entry.host.style.transform = hidden ? OFFSCREEN : '';
		setGpuRenderer(entry, !hidden);
		syncVisible(entry);
	}
}

export function getOrCreateTerm(
	key: string,
	container: HTMLElement,
	terminalId: () => string | undefined,
	hostId?: string,
): PooledTerm {
	const existing = pool.get(key);
	if (existing) return existing;

	const host = document.createElement('div');
	// Stacked, so every pooled terminal in this pane is exactly the pane's size
	// whether or not it is the visible one. `inset-0` of the container rather
	// than `h-full w-full` of a padded box: the padding is on the wrapper, so the
	// geometry `fitToHost` measures is the box inside it.
	host.className =
		'absolute inset-0 data-drop-target:outline-1 data-drop-target:outline-offset-4 data-drop-target:outline-primary';
	// Appended *before* `term.open`, so xterm's first measurement — char size,
	// scrollbar width, the initial render dimensions — is taken on an element
	// that has a layout. It used to open on a detached div and correct itself
	// on the first `fitToHost`.
	container.appendChild(host);

	const term = new XTerm({
		// Font, size, line height and cursor are the user's (ADR-0082).
		...terminalOptions(currentPrefs()),
		cursorBlink: true,
		allowProposedApi: true,
		scrollback: 10_000,
		theme: documentXtermTheme(currentTheme()),
		// **OSC 8 hyperlinks are a second, separate link path, and leaving this
		// unset crashed the app.** `WebLinksAddon` only handles URLs it finds by
		// regex; a link the program *declared* with OSC 8 goes to
		// `options.linkHandler` instead. Unset, xterm falls back to its own
		// default, which calls `window.confirm` — and the dialog plugin's init
		// script replaces `window.confirm` with `invoke('plugin:dialog|confirm')`,
		// a command plugin-dialog 2.7.1 does not register (only open/save/message).
		// So it rejected with "not allowed by ACL", which the old window-level
		// handler turned into a blanked window (F17). Even had it resolved, the
		// default then calls `window.open`, which is the wrong destination here.
		//
		// Claude Code emits OSC 8 for its login URL — which is how this was found,
		// and which answers the question roadmap item 15 had left open about
		// whether the CLI emits them at all. It does.
		linkHandler: createOscLinkHandler(),
	});
	term.loadAddon(new SearchAddon());

	// **The app's own bindings, let past xterm on purpose** (F28, ADR-0046).
	//
	// xterm owns every chord while it has focus, which is the rule that keeps
	// typing to Claude working. A handful of actions have to reach the app
	// anyway — settings, the sidebar search, a new session, the file panel — or
	// they are unreachable from the one surface you spend the day in. Returning
	// `false` means "xterm does not handle this": the key is not written to the
	// PTY and not defaulted, so it bubbles to the document listener the hotkey
	// manager registered.
	//
	// The list is **derived from the keymap**, read at the keystroke rather than
	// captured, because this terminal outlives every rebind: the pool keeps it
	// for the app's life (see below), and a snapshot taken at construction would
	// pass the chord the user has since moved away from.
	term.attachCustomKeyEventHandler((event) => {
		// **`Ctrl+V` on Windows is a paste in Claude's terminal** (F5), so an image
		// on the clipboard can reach it. Nothing is written or cancelled here: the
		// browser pastes, and the listener below sends the right key when there is
		// no text. Only the agent's terminal, and only Claude's.
		if (isWindowsPasteChord(event) && isWindows() && isClaudeTerminal(entry.terminalId())) {
			return false;
		}
		if (isShiftEnter(event)) {
			if (event.type === 'keydown') {
				event.preventDefault();
				// Through `onData`, so it reaches whichever PTY is current.
				term.input(SHIFT_ENTER_INPUT, true);
			}
			return false;
		}
		if (event.type !== 'keydown') return true;
		// Nothing without a modifier can be one of ours, and this runs on every
		// keystroke typed into the terminal.
		if (!event.ctrlKey && !event.metaKey) return true;
		// **Copy the selection** (F5). Only with one, so `Ctrl+C` is still the
		// interrupt — and `Cmd+C` still reaches the PTY — when nothing is selected.
		if (isCopyChord(event) && term.hasSelection()) {
			event.preventDefault();
			copySelection(term);
			return false;
		}
		const keymap = mergeKeymap(usePrefsStore.getState().keymapOverrides);
		for (const hotkey of hotkeysOverTerminal(keymap)) {
			if (matchesKeyboardEvent(event, hotkey)) return false;
		}
		return true;
	});

	// **Registration order is load-bearing, and getting it wrong is silent.**
	// xterm's `Linkifier._checkLinkProviderResult` only shows provider N's links
	// once every provider before it has replied *with nothing* — and it tests
	// that reply for falsiness. `WebLinksAddon` always calls back with an array,
	// `[]` when it found no URLs, and `[]` is truthy. So anything registered
	// after it can never produce a visible link, with no error anywhere: the
	// text simply doesn't underline, and a click falls through to the TUI's
	// mouse reporting. Found exactly that way (F19).
	//
	// Ours goes first, which is safe in both directions: it excludes URL spans
	// before it tokenises, so it never claims a link that belongs to
	// `WebLinksAddon`, and it calls back with `undefined` rather than `[]` when
	// it has none — which is what lets the addon behind it still work. That
	// `undefined` is not a style choice; it is this contract.
	term.loadAddon({
		activate: (t) =>
			t.registerLinkProvider(
				createFileLinkProvider(
					t,
					() => fileLinkContext(key),
					(event, link) => activateFileLink(key, event, link),
				),
			),
		dispose: () => undefined,
	});
	term.loadAddon(new WebLinksAddon(onLinkActivated));
	term.loadAddon(new UnicodeGraphemesAddon());
	// No WebGL addon here: it crashes WebKitGTK on some Linux setups (the
	// user's Zorin OS being one), so every terminal opens on the DOM renderer.
	// On Windows the one on screen moves to the GPU — see `setGpuRenderer`.
	term.open(host);

	const entry: PooledTerm = {
		host,
		term,
		cleanup: [],
		ptyAttached: false,
		disposed: false,
		terminalId,
		hostId,
	};
	pool.set(key, entry);

	// Forward keystrokes to the live PTY, encoded once and sent as an `Input`
	// frame. Asks the store at call time whether there is still a PTY. The old
	// screen of a resuming session holds them instead (`resumeSuspended`), all
	// but its focus reports, which describe a screen the new agent never had.
	const dataSub = term.onData((d) => {
		if (entry.held !== undefined) {
			if (d !== '\x1b[I' && d !== '\x1b[O') entry.held += d;
		} else if (entry.stream && entry.terminalId()) {
			coreClient(entry.hostId).write(entry.stream.slot, encoder.encode(d));
		}
	});
	entry.cleanup.push(() => dataSub.dispose());

	// xterm's geometry is the source of truth for the PTY's window size: every
	// dimension change (a `fit()` after reattaching, a window resize) is
	// forwarded here. Keeping this in ONE place means callers only ever have to
	// call `fit()` — they never compute cols/rows or talk to the PTY themselves.
	const resizeSub = term.onResize(({ cols, rows }) => pushSize(entry, cols, rows));
	entry.cleanup.push(() => resizeSub.dispose());

	// **Right-click copies when something is selected** (F5). WebKitGTK's own
	// menu greys `Copy` out, because the selection lives in xterm's rendered
	// layer rather than its textarea, so that menu could only ever paste. With
	// no selection the native menu is left alone and still pastes.
	const onContextMenu = (e: MouseEvent) => {
		if (!term.hasSelection()) return;
		e.preventDefault();
		copySelection(term);
	};
	host.addEventListener('contextmenu', onContextMenu);
	entry.cleanup.push(() => host.removeEventListener('contextmenu', onContextMenu));

	// **An image on the clipboard reaches Claude as its own paste key** (F5,
	// ADR-0083). xterm turns the `paste` event into text, and an image has none, so
	// without this the chord does nothing. Claude Code reads the image from the OS
	// clipboard when it gets `Alt+V` (Windows) or `Ctrl+V` (elsewhere), so that is
	// what is sent — through `input`, so it takes the same road as a keystroke.
	//
	// On `host`, in the capture phase: that sits above xterm's own listener on its
	// textarea, so it runs first whatever order the two were registered in, and
	// stopping the event there is what keeps xterm from also pasting an empty
	// string. A paste with any text is left to xterm untouched, and so is every
	// terminal that is not Claude's: Codex has no such key, a shell no use for one.
	const onPaste = (e: ClipboardEvent) => {
		if (!e.clipboardData || !isImageOnlyPaste(e.clipboardData)) return;
		if (!isClaudeTerminal(entry.terminalId())) return;
		e.preventDefault();
		e.stopPropagation();
		term.input(claudeImagePasteInput(isWindows()), true);
	};
	host.addEventListener('paste', onPaste, true);
	entry.cleanup.push(() => host.removeEventListener('paste', onPaste, true));

	listenForDrops();

	return entry;
}

/**
 * Spawn (or reuse) the PTY for this session and pipe its output into the pooled
 * terminal. The listeners live with the pooled term, not the React component,
 * so output keeps flowing while the session isn't on screen.
 *
 * Call this only AFTER the host is in the DOM and `fit()` has run: `term.open()`
 * measures a detached element, so before the first fit the terminal is still at
 * xterm's 80x24 default and the PTY would be born 80 columns wide — claude then
 * renders narrow until the next window resize.
 */
function attachPty(
	entry: PooledTerm,
	sessionId: string,
	projectId: string,
	projectCwd: string | null,
	initialPrompt?: string,
): void {
	attachStream(
		entry,
		(cols, rows) => ensureTerminal(sessionId, projectId, projectCwd, cols, rows, initialPrompt),
		// Not named after an agent: Rust decides which one runs, and its error
		// already says which CLI it could not find (F30).
		'Could not start the session',
	);
}

/**
 * Wire a pooled terminal to a PTY: spawn it, then attach its byte stream from
 * qursor-core and announce `terminal:exit`.
 *
 * Shared by the agent above and the footer shell (F23), which differ only in
 * which command mints the id — everything after that is one byte stream and one
 * exit, keyed by terminal id on both sides of the bridge.
 *
 * Call this only AFTER the host is in the DOM and `fit()` has run, for the
 * reason in `attachPty`'s note. `onStream` runs once keystrokes can reach the
 * PTY, which is after the spawn resolves.
 */
export function attachStream(
	entry: PooledTerm,
	spawn: (cols: number, rows: number) => Promise<string>,
	failLabel: string,
	onExit?: (code: number | null) => void,
	onStream?: () => void,
): void {
	if (entry.ptyAttached) return;
	entry.ptyAttached = true;

	const { term } = entry;

	spawn(term.cols, term.rows)
		.then(async (id) => {
			// The spawn was awaited; the terminal may not have survived it (a restart
			// or a dead-chip respawn disposes it). It is attached all the same, so the
			// slot the spawn handed out is taken and the detach below gives it back;
			// nothing is written into a disposed xterm, which throws.
			// This runs once per pooled xterm, before anything is written into it,
			// so the terminal's screen is asked for: a live one adopted after a
			// restart or a reload shows what it showed. A spawn's own slot skips it.
			const stream = await coreClient(entry.hostId).attach(
				id,
				(bytes) => {
					if (!entry.disposed) term.write(bytes);
				},
				{ snapshot: true },
			);
			if (entry.disposed) {
				stream.detach();
				return;
			}
			entry.stream = stream;
			onStream?.();
			// Reconcile once the stream is up. The PTY can be out of sync already: it
			// may predate this terminal (reused across a hot reload or a remount), or
			// a `fit()` may have landed while the spawn was in flight, before there
			// was a slot for `onResize` to push to.
			pushSize(entry, term.cols, term.rows);
			syncVisible(entry);
			const onExitEvent = (ev: TerminalExitEvent) => {
				if (!entry.disposed && ev.id === id) {
					// A suspended session keeps its last screen untouched until it resumes.
					if (!ev.suspended) {
						term.write(
							`\r\n\x1b[90m[process exited${ev.code !== null ? `: ${ev.code}` : ''}]\x1b[0m\r\n`,
						);
					}
					onExit?.(ev.code);
				}
			};
			// A host's terminal ends on the host's core, whose events only its own
			// connection hears (F51).
			const unExit = entry.hostId
				? coreClient(entry.hostId).on('terminalExit', onExitEvent)
				: await events.onTerminalExit(onExitEvent);
			// Registering a listener is itself awaited, so check once more before
			// handing it to a cleanup list nothing will run — otherwise a disposed
			// terminal leaves two live subscriptions behind.
			if (entry.disposed) {
				stream.detach();
				unExit();
				return;
			}
			entry.cleanup.push(() => {
				stream.detach();
				entry.stream = undefined;
			}, unExit);
		})
		.catch((e) => {
			if (entry.disposed || refusedForUpdate(e)) return;
			term.write(`\r\n\x1b[31m${failLabel}: ${formatError(e)}\x1b[0m\r\n`);
		});
}

/** A spawn the core refused because a restart is updating: the app is about to
 *  relaunch, and the new version starts the session, so the tab says nothing. */
function refusedForUpdate(e: unknown): boolean {
	return isUpdating() && isAppError(e) && e.kind === 'Conflict';
}

/**
 * Re-key a pooled terminal from the id a session started under to the one its
 * agent gave it (F30, ADR-0062). The xterm, its scrollback and its listeners
 * are untouched — they are filtered by *terminal* id, which does not change —
 * only the map entry moves, so the session route mounting under the new id
 * finds the same terminal. The store is re-keyed by the caller in the same
 * breath (`rebindSession`).
 */
export function rebindTerminal(from: string, to: string): void {
	const entry = pool.get(from);
	if (!entry || from === to) return;
	pool.delete(from);
	pool.set(to, entry);
	// **Keystrokes follow the id too.** `terminalId` is a closure over the
	// session id the terminal was created for, read on every `onData` and
	// `onResize`; with the store re-keyed to `to`, a lookup by `from` answers
	// `undefined` and every key after the first turn is silently dropped — which
	// is how a Codex approval prompt sat unanswerable on 2026-09-22.
	entry.terminalId = () => agentTerminalId(to);
	const inFlight = spawnInFlight.get(from);
	if (inFlight) {
		spawnInFlight.delete(from);
		spawnInFlight.set(to, inFlight);
	}
}

/** Dispose the pooled terminal for a session (used by restart). Does not kill
 *  the PTY — callers do that separately if needed. */
/** The last `count` lines of a session's terminal as text, down to the cursor
 *  (F39). Empty when the session has no terminal in the pool. */
export function readSessionTail(sessionId: string, count: number): string[] {
	const buffer = pool.get(sessionId)?.term.buffer.active;
	if (!buffer) return [];
	const end = buffer.baseY + buffer.cursorY;
	const lines: string[] = [];
	for (let y = Math.max(0, end - count + 1); y <= end; y++) {
		lines.push(buffer.getLine(y)?.translateToString(true) ?? '');
	}
	return lines;
}

/**
 * Send text to a session's agent as if it were typed (F39, ADR-0091): pasted,
 * so bracketed paste applies where the agent asked for it, and out through
 * `onData` like every keystroke. `submit` adds the Enter. False when there is
 * no live PTY to send it to.
 */
export function sendToSession(sessionId: string, text: string, submit: boolean): boolean {
	const entry = pool.get(sessionId);
	if (!entry?.terminalId()) return false;
	entry.userInput?.();
	if (text) entry.term.paste(text);
	if (submit) entry.term.input('\r');
	return true;
}

/** Put the caret in a session's terminal. */
export function focusTerminal(sessionId: string): void {
	pool.get(sessionId)?.term.focus();
}

/** One keystroke to a session's agent, unpasted — what a menu's number key
 *  needs, since a pasted digit is text, not a choice (F39). */
export function pressKey(sessionId: string, key: string): boolean {
	const entry = pool.get(sessionId);
	if (!entry?.terminalId()) return false;
	entry.userInput?.();
	entry.term.input(key);
	return true;
}

export function disposeTerminal(sessionId: string): void {
	const entry = pool.get(sessionId);
	if (!entry) return;
	// Out of the pool before its cleanups run, so one that disposes again — a
	// resume's, for the screen it replaced — cannot reach this entry twice.
	pool.delete(sessionId);
	entry.disposed = true;
	for (const fn of entry.cleanup) fn();
	entry.term.dispose();
	entry.host.remove();
}

/**
 * Restart a session: throw the pooled xterm away, then ask the mounted
 * `<Terminal>` to tear down and spawn a fresh one against the same session id.
 *
 * **One function because two surfaces ask for it** — the session header's
 * `Restart` and a click on a stopped tab (F16). A restart that disposed the pool
 * on one path and not the other would reattach to the dead pane reading
 * `[process exited]` instead of starting anything, and the two surfaces have
 * already been made to agree about closing for exactly this reason.
 *
 * The epoch lives in the store rather than in a component because the tab strip
 * has no way to reach the session route's state — and because clicking the
 * stopped tab you are *already on* navigates nowhere, so nothing would remount.
 *
 * Kills nothing: it is only reachable for a session with no live PTY.
 *
 * **Not for a suspended session**, which comes back by itself once it is in
 * front, on the screen it left (`resumeSuspended`). Disposing here would throw
 * that screen away on the click that brought the tab forward.
 */
export function restartSession(sessionId: string): void {
	if (useTerminalStore.getState().suspended[sessionId]) return;
	disposeTerminal(sessionId);
	useTerminalStore.getState().requestRestart(sessionId);
}

/**
 * The pane a routine's terminal lives in until somebody opens it (F22).
 *
 * Offscreen rather than `display: none`: xterm measures its host to decide the
 * grid, and a box with no layout is born 80×24 — so `claude` would render at 80
 * columns and stay there until the session was opened and resized. A real box
 * parked off the left edge has a real size and never paints.
 *
 * One element for the app's lifetime, and hosts move out of it exactly once,
 * when the session is first opened. That is the same move the pool already
 * makes coming back from the project route, which is why it is safe here — see
 * the note at the `<Terminal>` mount effect.
 */
let routinePane: HTMLDivElement | null = null;

function getRoutinePane(): HTMLDivElement {
	if (routinePane?.isConnected) return routinePane;
	const pane = document.createElement('div');
	pane.dataset.testid = 'routine-pane';
	pane.setAttribute('aria-hidden', 'true');
	// Sized like a comfortable terminal so the PTY is born with a usable grid,
	// and pushed out of the viewport rather than hidden, for the reason above.
	pane.style.cssText =
		'position:fixed;left:-10000px;top:0;width:900px;height:600px;pointer-events:none;';
	document.body.appendChild(pane);
	routinePane = pane;
	return pane;
}

/**
 * Start the session a routine came due for (F22, ADR-0026 § 2).
 *
 * The runner decided *when* and wrote every row before emitting; this only
 * spawns. It is the one spawn in the app that no route asked for, which is why
 * it lives beside the pool rather than in a component: there is no component.
 *
 * Idempotent — a fire for a session that already has a terminal does nothing,
 * so a re-emitted event cannot start a second `claude`.
 */
export function startRoutineSession(fire: RoutineFireEvent): void {
	if (useTerminalStore.getState().bySession[fire.sessionId]) return;
	useTerminalStore
		.getState()
		.setRoutineOrigin(fire.sessionId, fire.routineId, fire.routineName, Date.now());
	const entry = getOrCreateTerm(fire.sessionId, getRoutinePane(), () =>
		agentTerminalId(fire.sessionId),
	);
	fitToHost(entry);
	attachPty(entry, fire.sessionId, fire.projectId, fire.cwd, fire.prompt);
}

/**
 * Start the session an agent asked for with `startSession` (the headless spawn
 * of ADR-0026, fresh id as ADR-0078).
 *
 * Same headless spawn as {@link startRoutineSession}: the prompt rides in as
 * `initialPrompt`, so no tab opens and no focus moves. The caller's agent is
 * set first so `ensureTerminal` launches that one.
 */
export function startAgentSession(sessionId: string, e: AgentSessionStartEvent): void {
	useTerminalStore.getState().setLaunchAgent(sessionId, e.agent);
	const entry = getOrCreateTerm(sessionId, getRoutinePane(), () => agentTerminalId(sessionId));
	fitToHost(entry);
	attachPty(entry, sessionId, e.projectId, e.cwd, e.prompt);
}

function ensureTerminal(
	sessionId: string,
	projectId: string,
	projectCwd: string | null,
	cols: number,
	rows: number,
	initialPrompt?: string,
): Promise<string> {
	const existing = useTerminalStore.getState().bySession[sessionId];
	if (existing) return Promise.resolve(existing.terminalId);

	let pending = spawnInFlight.get(sessionId);
	if (!pending) {
		// The launch override, if the `+` menu set one for this id (F30). Taken,
		// not read: a restart of the same session resolves the agent from its
		// row like any resume, which is what the override was for one click of.
		const agent = useTerminalStore.getState().takeLaunchAgent(sessionId);
		// A human gesture may bring a first message and a directory of its own
		// (ADR-0078). A routine passes its prompt as the parameter and takes none.
		const launch =
			initialPrompt === undefined
				? useTerminalStore.getState().takeLaunch(sessionId)
				: { prompt: undefined, cwd: undefined };
		pending = liveAdopted
			.then(() => {
				// Adopted from the core after a reload: attach, never spawn twice.
				const adopted = useTerminalStore.getState().bySession[sessionId];
				if (adopted) return { id: adopted.terminalId, agent: adopted.agent, adopted: true };
				return cmd
					.terminalSpawn({
						sessionId,
						projectId,
						cwd: launch.cwd ?? projectCwd ?? undefined,
						cols,
						rows,
						initialPrompt: initialPrompt ?? launch.prompt,
						agent,
					})
					.then((s) => ({ ...s, adopted: false }));
			})
			.then(({ id, agent, adopted }) => {
				if (adopted) {
					spawnInFlight.delete(sessionId);
					return id;
				}
				// A prompt *parameter* means a routine fired this (F22), and a
				// routine's session gets no tab until a human opens it. A prompt a
				// human brought (ADR-0078) is not the parameter, so it gets one.
				useTerminalStore
					.getState()
					.attach(sessionId, id, projectId, { openTab: initialPrompt === undefined, agent });
				spawnInFlight.delete(sessionId);
				return id;
			})
			.catch((e) => {
				spawnInFlight.delete(sessionId);
				// A suspended session that failed to come back is not coming back by
				// itself: its tab is stopped, and a click restarts it (issue #10, F16).
				useTerminalStore.getState().clearSuspended(sessionId);
				throw e;
			});
		spawnInFlight.set(sessionId, pending);
	}
	return pending;
}

/**
 * Bring a suspended session back (issue #10): called when its tab is the one on
 * screen and the window has focus, with no click. The spawn is `ensureTerminal`'s,
 * and the core picks `--resume` for a suspended session.
 *
 * **The old screen stays until the new one draws.** It moves to
 * `resumingKey`; the new xterm is built hidden under the session's own key and
 * takes its place at its first output that draws a character, which is when the
 * old one is disposed. Claude reprints the conversation itself on `--resume`, so drawing
 * into a fresh xterm is what keeps the history from appearing twice.
 *
 * **Keys typed into the old screen are held** (`PooledTerm.held`) and sent
 * once, in order, at the first `waiting_input` after the spawn — the `✳` title,
 * the one readiness signal the renderer sees. The tab reads "Resuming…" until
 * then. Keys typed once the new screen is up go straight to its PTY, as on any
 * terminal: whoever sees the agent's screen can see what it is ready for. A
 * new terminal that leaves the store before it is ready (it exited) takes the
 * held keys and the mark with it; so does one that draws with nothing held,
 * and so does the first input into the new screen while keys are held. One
 * that exits having drawn nothing leaves the old screen on, under a stopped tab.
 *
 * A failed spawn writes its error into the old screen, which takes its key back,
 * and `ensureTerminal` drops the suspended mark: the tab is stopped, and a click
 * restarts it as any stopped tab (F16). Nothing retries by itself.
 *
 * The caller has checked that the session has a pooled screen (`pool.has`).
 */
export function resumeSuspended(
	sessionId: string,
	projectId: string,
	projectCwd: string | null,
): Promise<string> {
	// Already back, or on its way: a second call, or a first build whose mount
	// spawned it with nothing on screen to keep.
	const live = useTerminalStore.getState().bySession[sessionId];
	if (live) return Promise.resolve(live.terminalId);
	const pending = spawnInFlight.get(sessionId);
	if (pending) return pending;
	const old = pool.get(sessionId) as PooledTerm;

	pool.delete(sessionId);
	pool.set(resumingKey(sessionId), old);
	// The old screen belongs to no PTY any more: nothing it does may reach the
	// new one, whose id the store now answers for this session.
	old.terminalId = () => undefined;
	old.held = '';
	useTerminalStore.getState().markResuming(sessionId);

	// A pooled host is in a pane from its construction until its dispose. Read
	// again at the swap: a remount meanwhile moves both into a new pane.
	const next = getOrCreateTerm(sessionId, old.host.parentElement as HTMLElement, () =>
		agentTerminalId(sessionId),
	);
	next.host.style.visibility = 'hidden';
	next.host.style.transform = OFFSCREEN;
	fitToHost(next);

	// Every step below runs at most once, and only on this resume's own old
	// screen: `next` keeps these cleanups for life, and becomes the old screen
	// of the session's next resume.
	const disposeOld = () => {
		if (pool.get(resumingKey(sessionId)) === old) disposeTerminal(resumingKey(sessionId));
	};
	let done = false;
	const finish = () => {
		if (done) return;
		done = true;
		unsubscribe();
		typedOnNew.dispose();
		next.host.removeEventListener('paste', endHold, true);
		next.host.removeEventListener('compositionend', endHold);
		next.userInput = undefined;
		old.held = undefined;
		useTerminalStore.getState().clearResuming(sessionId);
	};
	// Held keys go at the first `waiting_input`, and not before the stream is
	// up: until then `onData` has nowhere to send them.
	let ready = false;
	let streaming = false;
	const deliver = () => {
		if (done || !ready || !streaming) return;
		const keys = old.held;
		finish();
		// Through `onData`, like every keystroke.
		if (keys) next.term.input(keys);
	};
	const unsubscribe = useTerminalStore.subscribe((s, prev) => {
		const now = s.bySession[sessionId];
		if (now?.status === 'waiting_input') {
			ready = true;
			deliver();
		} else if (!now && prev.bySession[sessionId]) {
			// Exited. If it drew nothing, the old screen stays on, under a stopped
			// tab: the exit line `attachStream` writes is no reason to swap.
			firstOutput.dispose();
			finish();
		}
	});
	// Input into the new screen while keys are still held means the `✳` was
	// missed — it landed before the store knew the terminal, or the agent opened
	// with a dialog of its own. The held keys are dropped, not sent: they could
	// answer a question their owner has not read. The new input goes through.
	// A key, a paste, an IME's text or the app's own sends (`userInput`), and
	// not `onData`: xterm answers the agent's own queries through it too
	// (`CSI c`, focus reports once 1004 is on), and Claude Code asks at startup,
	// so those would drop the keys with nothing typed.
	const endHold = () => {
		if (old.held) finish();
	};
	const typedOnNew = next.term.onKey(endHold);
	next.host.addEventListener('paste', endHold, true);
	next.host.addEventListener('compositionend', endHold);
	next.userInput = endHold;
	// The first output that draws something: a TUI opens with modes and a title,
	// and swapping on those would show a blank screen until it redraws. A
	// visible row with a non-blank character on it is the signal (a row painted
	// only with background colour does not count); the scan stops with the swap.
	const firstOutput = next.term.onWriteParsed(() => {
		const buffer = next.term.buffer.active;
		let drawn = false;
		for (let y = 0; y < next.term.rows && !drawn; y++) {
			drawn = !!buffer.getLine(buffer.viewportY + y)?.translateToString(true);
		}
		if (!drawn) return;
		firstOutput.dispose();
		// Only onto the screen if the old one is still on it: the tab may have been
		// left meanwhile, and the new one then waits hidden for its next mount.
		if (old.host.style.visibility !== 'hidden') {
			const hadFocus = old.host.contains(document.activeElement);
			showOnly(old.host.parentElement as HTMLElement, next);
			if (hadFocus) next.term.focus();
		}
		disposeOld();
		if (!old.held) finish();
	});
	// Disposing the new terminal before it is ready takes the old screen with it,
	// so neither outlives a restart or a close.
	next.cleanup.push(finish, () => firstOutput.dispose(), disposeOld);

	const resumed = ensureTerminal(
		sessionId,
		projectId,
		projectCwd,
		next.term.cols,
		next.term.rows,
	).catch((e) => {
		pool.delete(resumingKey(sessionId));
		disposeTerminal(sessionId);
		old.terminalId = () => agentTerminalId(sessionId);
		pool.set(sessionId, old);
		if (!refusedForUpdate(e)) {
			old.term.write(`\r\n\x1b[31mCould not start the session: ${formatError(e)}\x1b[0m\r\n`);
		}
		throw e;
	});
	attachStream(
		next,
		() => resumed,
		'Could not start the session',
		undefined,
		() => {
			streaming = true;
			deliver();
		},
	);
	return resumed;
}

interface TerminalProps {
	sessionId: string;
	projectId: string;
	/** The project's folder. **Three states, and the third one matters**
	 *  (PERF-09): a path, `null` for a project that has none, and `undefined`
	 *  while `list_projects` has not answered yet. This is in the mount effect's
	 *  dependency list, so without the distinction a cold switch ran that effect
	 *  twice — once with no cwd, reaching `attachPty` and spawning without one,
	 *  then again with the real value — and the cleanup in between hid the host
	 *  the first run had just shown. */
	projectCwd: string | null | undefined;
	/** The cwd recorded in this session's transcript, when there is one. First
	 *  base a relative path in the output resolves against (F19). */
	sessionCwd: string | null;
	/** Which mode's body this terminal lives in (F44). Canvas mode's agent panel
	 *  shows a session the hidden Sessions route also holds, and a pooled host has
	 *  one parent: only the surface whose mode is on screen owns it. The Server
	 *  mode's agent pane is a third such surface (F46). */
	surface?: 'sessions' | 'canvas' | 'servers';
}

export function Terminal({
	sessionId,
	projectId,
	projectCwd,
	sessionCwd,
	surface = 'sessions',
}: TerminalProps) {
	const active = useGitModeStore((s) => s.mode === surface);
	const containerRef = useRef<HTMLDivElement>(null);
	// File links in the agent's output (F19). **Session cwd first, then the
	// project root**: the same string for a fresh session, and different for a
	// resumed one started in a subdirectory — or in another worktree, which is
	// the case F21 turns on.
	//
	// **The PTY itself is spawned from the session's recorded cwd too**, but that
	// decision is Rust's rather than this component's: `attachPty` passes
	// `projectCwd` and `TerminalManager::resume_cwd` overrides it out of the
	// index. It has to be here as well, because this component learns
	// `sessionCwd` from a query that resolves after it has already mounted and
	// spawned.
	useFileLinks({
		termKey: sessionId,
		bases: [sessionCwd, projectCwd ?? null],
		treeRoot: projectCwd ?? null,
		focus: () => pool.get(sessionId)?.term.focus(),
	});

	useEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		// Wait for the answer rather than spawning against a guess (PERF-09).
		// `undefined` is "`list_projects` has not said yet"; `null` is "it said,
		// and there is no folder", which is a real answer and does run.
		if (projectCwd === undefined) return;
		// Not this surface's turn: leaving `active` ran the cleanup that hid the
		// host, and coming back re-adopts it below (F44).
		if (!active) return;

		// **Looking at a session is what opens it.** A routine's session is live
		// with no tab until now (ADR-0026), and `attach` — where a tab otherwise
		// comes from — ran when it spawned. Without this the strip never gains the
		// tab and the session you are looking at is unreachable from it.
		useTerminalStore.getState().openTab(sessionId, projectId);

		// **A terminal built for the first time waits for the frame after this
		// one** (PERF-09). Constructing an xterm and fitting it is 55-160ms of
		// main thread on WebKitGTK, and run here it held back the header the same
		// commit had just rendered: a first open painted its chrome at 78-164ms
		// against a 100ms budget. The rAF lands before the next paint and the
		// timeout after it, so the header and the tab reach the screen first and
		// the body follows — which is what the budget allows it to do, since it
		// waits on the PTY either way. A pooled terminal has nothing to build and
		// is still shown in the same frame, which is the 33ms budget.
		let teardown: (() => void) | undefined;
		const mount = () => {
			const entry = getOrCreateTerm(sessionId, container, () => agentTerminalId(sessionId));
			// Only ever true for a terminal built against a *previous* pane — the
			// session route's pane survives a tab switch, so switching session moves
			// nothing. Coming back from the project route does, and there is no way
			// around it: the pane React unmounted took its children with it. A
			// routine's terminal is the third case: it was born in the offscreen pane
			// and this is the first time anybody has looked at it (F22).
			const adopted = entry.host.parentElement !== container;
			// A session still resuming shows the screen it left, not the new
			// terminal that has drawn nothing yet (`resumeSuspended`). The two share
			// a pane, so the old one moves with it.
			const resuming = pool.get(resumingKey(sessionId));
			if (adopted) {
				container.appendChild(entry.host);
				if (resuming) container.appendChild(resuming.host);
			}
			showOnly(container, resuming ?? entry);
			// Size the terminal to its container before the PTY exists, so the spawn
			// carries the real cols/rows. `fit()` reads layout synchronously, and the
			// host has a layout by now, so this measures the final width. If the
			// container has none yet (zero-sized during a route transition) fit() is a
			// no-op and the timer below catches up — `onResize` then forwards the
			// corrected size to the PTY.
			fitToHost(entry);
			// A suspended session spawns only in front, like its resume below: with
			// the window away it waits there for focus, and during an update for the
			// new version.
			if (
				!useTerminalStore.getState().suspended[sessionId] ||
				(useAttentionStore.getState().windowFocused && !isUpdating())
			) {
				attachPty(entry, sessionId, projectId, projectCwd);
			}

			// An adopted terminal was measured against a different box — the routine
			// pane's fixed 900×600, or a pane that has since unmounted — so the first
			// paint in this one is at the old grid until something redraws it. Fit and
			// force a repaint on the next frame, when the new layout is real.
			if (adopted) {
				requestAnimationFrame(() => {
					fitToHost(entry);
					entry.term.refresh(0, entry.term.rows - 1);
				});
			}

			const focusTimer = setTimeout(() => {
				fitToHost(entry);
				// Coming back to a pooled terminal: jump to the latest output (the live
				// prompt) rather than wherever the buffer was last scrolled. Into the
				// screen on show, which holds what is typed while it resumes.
				const shown = pool.get(resumingKey(sessionId)) ?? entry;
				shown.term.scrollToBottom();
				shown.term.focus();
			}, 0);

			// `fit()` is all this needs to do — the terminal's `onResize` handler
			// pushes the new geometry to the PTY, which `pushSize` holds until a
			// panel drag ends (PERF-30).
			//
			// This and the teardown read the pool when they run, not `entry`: a resume
			// replaces this session's xterm while it is on screen, and keeps the old
			// one beside it until then (`resumeSuspended`): the one on show, so it is
			// fitted too.
			const ro = new ResizeObserver(() => {
				fitToHost(pool.get(sessionId) ?? entry);
				const resuming = pool.get(resumingKey(sessionId));
				if (resuming) fitToHost(resuming);
			});
			ro.observe(container);

			teardown = () => {
				clearTimeout(focusTimer);
				ro.disconnect();
				// Hide, never detach, and never dispose: the pooled terminal keeps its
				// scrollback and its listeners, and keeping its box in the document is
				// what keeps the wheel working when you come back (see `showOnly`).
				// Off screen for the same reason `showOnly` moves it: a terminal nobody
				// is looking at should not be rendering.
				for (const shown of [pool.get(sessionId) ?? entry, pool.get(resumingKey(sessionId))]) {
					if (!shown) continue;
					shown.host.style.visibility = 'hidden';
					shown.host.style.transform = OFFSCREEN;
					releaseGpuRenderer(shown);
					syncVisible(shown);
				}
			};
		};
		if (pool.has(sessionId)) {
			mount();
			return () => teardown?.();
		}
		let deferred: ReturnType<typeof setTimeout> | undefined;
		const frame = requestAnimationFrame(() => {
			deferred = setTimeout(mount, 0);
		});
		return () => {
			cancelAnimationFrame(frame);
			clearTimeout(deferred);
			teardown?.();
		};
	}, [sessionId, projectId, projectCwd, active]);

	// **A suspended session resumes once it is in front** (issue #10): its tab on
	// screen and the window focused, so this runs again when focus comes back.
	// After the mount effect, which has put the old screen in this pane. A
	// terminal not built yet is left alone: its mount is a frame away, and the
	// spawn that mount makes is the resume. One the mount built with the window
	// away has no PTY and nothing on it to keep, so its spawn is the resume.
	// Not while a restart is updating: the core suspended it to stop, and takes
	// no spawn until the new version resumes it. An update that fails clears
	// `updating`, and this runs again.
	const suspended = useTerminalStore((s) => s.suspended[sessionId] === true);
	const windowFocused = useAttentionStore((s) => s.windowFocused);
	const updating = useUpdaterStore((s) => s.updating);
	useEffect(() => {
		if (!suspended || !windowFocused || !active || projectCwd === undefined || updating) return;
		const entry = pool.get(sessionId);
		if (!entry) return;
		if (!entry.ptyAttached) {
			attachPty(entry, sessionId, projectId, projectCwd);
			return;
		}
		// The error is already written into the old screen: handled, not swallowed.
		void resumeSuspended(sessionId, projectId, projectCwd).catch(() => undefined);
	}, [sessionId, projectId, projectCwd, active, suspended, windowFocused, updating]);

	// The padding is breathing room for the output (ADR-0082), and its 16px at
	// the sides is also the slack the rows paint into at a fractional zoom — see
	// the last-column rule in the desktop app's stylesheet, which needs at least
	// 8px of it — and `overflow-hidden` is what keeps that spill inside the pane.
	// The inner element is the hosts' positioning parent, so the padding stays in
	// one place and `fitToHost` measures the box inside it.
	return (
		<div className="h-full w-full overflow-hidden bg-terminal px-4 py-3">
			<div ref={containerRef} className="relative h-full w-full" />
		</div>
	);
}
