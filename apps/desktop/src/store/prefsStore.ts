import type { Routing } from '@lib/routing';
import type { ChatProvider } from '@locus/types';
import type { KeymapOverrides } from '@lib/keymap';
import type { MotionPref } from '@lib/motion';
import type { TerminalCursor, TerminalFontId } from '@lib/monoFont';
import type { ThemePref } from '@lib/theme';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { legacyDiffInline } from '@store/diffInlineHandover';
import { deferredLocalStorage } from '@lib/persistStorage';

/**
 * User preferences the **renderer alone** reads (F11, ADR-0013).
 *
 * Three stores, split by who reads a value and how fast it is needed:
 * layout state (`panelStore`, `sidebarStore`, `zoomStore`) is dragged rather
 * than set, anything **Rust** must read goes in the SQLite `settings` table,
 * and everything left is here.
 *
 * **localStorage, synchronously.** An async store would hydrate a tick after
 * first paint, so every preference would show its default for a frame — which
 * for a switch is a lie on screen and for a width is a visible jump. That is
 * the whole reason `tauri-plugin-store` was removed rather than finally used.
 *
 * **This is not a merger of the other three.** Nobody sets a panel width in a
 * settings page, and keeping them apart means a future "reset settings" does
 * not also reset your window layout.
 */
interface PrefsState {
	chatProvider: ChatProvider | 'recent';
	delegateProvider: ChatProvider | 'recent';
	routing: Routing;
	parallelDelegates: number;
	/** Diff viewer: inline (unified) rather than side-by-side (F13).
	 *
	 *  Lived in `panelStore` until F11, for want of anywhere better. It arrives
	 *  here through a one-time read-across (`diffInlineHandover`), because a
	 *  preference that silently resets is worse than one that never moved. */
	diffInline: boolean;
	/** Ask before closing a live session with the `X` — the tab's and the
	 *  session header's, which are one gesture (F10, F16).
	 *
	 *  **On by default**, and only ever consulted while Claude is working:
	 *  `needsCloseConfirm` owns that half. Turning it off is the human setting
	 *  the rules agents run under (`00-overview.md` § "The operating model"),
	 *  not the app deciding an irreversible act isn't worth an ask. */
	confirmCloseSession: boolean;
	/** Ask before closing a live session by **middle-clicking** its tab.
	 *
	 *  A second switch rather than a row of the one above, because middle-click
	 *  has no aim to it: somebody who finds the question tedious on a deliberate
	 *  `×` may still want it on a stray wheel-click. No master switch — that
	 *  would produce a matrix with a dead cell and a UI that greys rows out to
	 *  explain itself. */
	confirmCloseMiddleClick: boolean;
	/** Start a markdown document's frontmatter panel open rather than collapsed
	 *  (F7).
	 *
	 *  **On by default**, for the same reason `restoreTabs` is: the fields were
	 *  already on screen before there was a panel to put them in — badly, as one
	 *  run-together paragraph — so a switch arriving after the behaviour must not
	 *  quietly take information away. It sets the state each document *opens* in;
	 *  the panel's own chevron is a peek and is deliberately not written back. */
	frontmatterOpen: boolean;
	/** Reopen the session tabs you had on launch (F16).
	 *
	 *  **On by default, and that default is settled by history rather than
	 *  taste**: restore shipped unconditionally because this surface did not
	 *  exist yet, so the switch arrives after the behaviour and must not
	 *  silently change what people already have. */
	restoreTabs: boolean;
	/** Show times on a 24-hour clock rather than with AM/PM.
	 *
	 *  **A display rule, not a locale.** The browser's own locale decides how
	 *  `toLocaleString` and a native `<input type="time">` render, and those two
	 *  disagreed with the app's own 24-hour text — a routine's editor could show
	 *  `09:00 AM` in the field and `Next: today 9:00` under it. So the app states
	 *  the rule once and every surface that prints a clock reads it, including
	 *  the routine editor's time field, which is why that field is ours rather
	 *  than the native control (F22). */
	clock24: boolean;
	/** Light, dark, or whatever the OS appearance is (roadmap item 32 (#28)).
	 *
	 *  **`system` by default.** The dark theme is the product's identity
	 *  (`DESIGN.md`), but somebody who runs their desktop light has said what
	 *  they want to look at, and the light palette is a translation of the dark
	 *  one rather than a lesser copy of it. `lib/theme.ts` resolves and applies
	 *  it. */
	theme: ThemePref;
	/** Whether the app animates: `system` follows the OS's reduced-motion setting
	 *  (ADR-0160). `lib/motion.ts` resolves and applies it. */
	motion: MotionPref;
	/** The keyboard bindings the user has changed, and **only** those (F28).
	 *
	 *  The whole table is not stored: what is saved is the difference from the
	 *  shipped map, so a default we change in a later release still reaches
	 *  somebody who pressed Save once. A key present with a `null` value means
	 *  deliberately unbound, which is a different state from absent. See
	 *  `lib/keymap.ts` for the merge. */
	keymapOverrides: KeymapOverrides;
	/** The review instructions of "Review with agent" (F31, ADR-0078): what the
	 *  agent looks for and how it reports, the last sentence of the prompt.
	 *
	 *  Only the renderer reads it, when the session starts, so it lives here
	 *  (ADR-0013). **Empty means the shipped default**, stored as `''` rather than
	 *  a copy of the default text, so a default we improve later still reaches
	 *  somebody who never wrote their own, the same reasoning as `keymapOverrides`. */
	prReviewInstructions: string;
	/** The terminal's font, as a preset id from `lib/monoFont` (ADR-0082). An id
	 *  rather than a stack, so a stack we improve later reaches everyone, and an
	 *  id that no longer exists falls back to the bundled face. */
	terminalFont: TerminalFontId;
	/** The terminal's font size in px, 10 to 20. 13 is what every terminal drew
	 *  before this was a setting. */
	terminalFontSize: number;
	/** The terminal's line height as a multiple, 1.0 to 1.6. Above 1.0 the DOM
	 *  renderer leaves gaps in box-drawing glyphs; see ADR-0082. */
	terminalLineHeight: number;
	/** The cursor's shape; the block it used to be is one choice of three. */
	terminalCursor: TerminalCursor;
	/** Show the status bar of plan limits and session cost along the window's
	 *  bottom edge (usage monitor). **On by default**: it is the feature, and
	 *  somebody who does not want it says so once. */
	showStatusBar: boolean;

	/** The diff footer's own toggle (F13), which sets the same value the Editor
	 *  section defaults: flipping it there is a choice about how you read diffs,
	 *  and it would be strange for the two to disagree about what "default"
	 *  means. The modal reads saved preferences when it opens, so a toggle made
	 *  behind it is picked up next time rather than fighting an open draft. */
	setDiffInline: (inline: boolean) => void;
	/** Replace every preference at once — what the settings modal's Save does.
	 *  One call rather than a setter per field, so a Save is one store write and
	 *  therefore one localStorage write, and a half-applied save cannot exist. */
	applyPrefs: (next: Prefs) => void;
}

/** The values, without the action. What Save hands in and what the draft
 *  diffing in `lib/settingsDraft.ts` compares. */
export type Prefs = Omit<PrefsState, 'applyPrefs' | 'setDiffInline'>;

/** The shipped defaults. Not exported: every reader wants the *current*
 *  preferences, and a second door onto the defaults is how a surface ends up
 *  showing one while the store holds the other. */
const DEFAULT_PREFS: Prefs = {
	chatProvider: 'recent',
	delegateProvider: 'recent',
	routing: { smart: false, defaults: {} },
	parallelDelegates: 3,
	diffInline: false,
	confirmCloseSession: true,
	confirmCloseMiddleClick: true,
	frontmatterOpen: true,
	restoreTabs: true,
	// 24-hour by default: this app is a developer tool, and every timestamp it
	// already prints beside a clock — a commit, a log line — is unambiguous.
	clock24: true,
	// Light by default since ADR-0096: the redesign's Paper theme is the face of
	// the app; `system` stays one click away in Settings.
	theme: 'light',
	// Follows the OS; a missing key in an older store reads as this too.
	motion: 'system',
	// Nothing overridden: the shipped map is `SHORTCUT_SPECS`, and an empty
	// object here is what makes "reset all" a deletion rather than a copy of a
	// table that would go stale.
	keymapOverrides: {},
	// Empty: use `DEFAULT_PR_REVIEW_INSTRUCTIONS`, which lives with the prompt.
	prReviewInstructions: '',
	terminalFont: 'jetbrains',
	terminalFontSize: 13,
	// 1.0, not roomier: xterm's DOM renderer draws box-drawing characters as font
	// glyphs, so any line height above 1.0 breaks the vertical strokes of Claude's
	// input box into segments (ADR-0082).
	terminalLineHeight: 1,
	terminalCursor: 'bar',
	showStatusBar: true,
};

/**
 * Bring stored preferences forward. Version 2 (ADR-0096) moves a stored
 * `system` theme to `light` once, because `system` was the default until then
 * and so says nothing about what the person chose; `dark` is a choice and stays.
 */
export function migratePrefs(state: unknown, from: number): unknown {
	if (from >= 2 || !state || typeof state !== 'object') return state;
	const prefs = state as Record<string, unknown>;
	return prefs.theme === 'system' ? { ...prefs, theme: 'light' } : prefs;
}

export const usePrefsStore = create<PrefsState>()(
	persist(
		(set) => ({
			...DEFAULT_PREFS,
			// The handover, read before anything writes: see `diffInlineHandover`.
			// `persist` overwrites this with the stored value once there is one, so
			// it only decides the very first launch after the move.
			diffInline: legacyDiffInline() ?? DEFAULT_PREFS.diffInline,
			setDiffInline: (diffInline) => set({ diffInline }),
			applyPrefs: (next) => set({ ...next }),
		}),
		{
			name: 'locus.prefs',
			// Deferred rather than written on every `set` (PERF-12) — see
			// `lib/persistStorage`.
			storage: deferredLocalStorage(),
			version: 2,
			migrate: migratePrefs,
			// Named `Prefs` rather than spelled out, so a preference added to the
			// interface and not to storage is a type error rather than a value that
			// quietly stops persisting.
			partialize: (s): Prefs => ({
				chatProvider: s.chatProvider,
				delegateProvider: s.delegateProvider,
				routing: s.routing,
				parallelDelegates: s.parallelDelegates,
				diffInline: s.diffInline,
				confirmCloseSession: s.confirmCloseSession,
				confirmCloseMiddleClick: s.confirmCloseMiddleClick,
				frontmatterOpen: s.frontmatterOpen,
				restoreTabs: s.restoreTabs,
				clock24: s.clock24,
				theme: s.theme,
				motion: s.motion,
				keymapOverrides: s.keymapOverrides,
				prReviewInstructions: s.prReviewInstructions,
				terminalFont: s.terminalFont,
				terminalFontSize: s.terminalFontSize,
				terminalLineHeight: s.terminalLineHeight,
				terminalCursor: s.terminalCursor,
				showStatusBar: s.showStatusBar,
			}),
		},
	),
);

/** The saved preferences as a plain object — what the settings modal opens its
 *  draft from, and what `settingsDraft` diffs against. */
export function currentPrefs(): Prefs {
	const s = usePrefsStore.getState();
	return {
		chatProvider: s.chatProvider,
		delegateProvider: s.delegateProvider,
		routing: s.routing,
		parallelDelegates: s.parallelDelegates,
		diffInline: s.diffInline,
		confirmCloseSession: s.confirmCloseSession,
		confirmCloseMiddleClick: s.confirmCloseMiddleClick,
		frontmatterOpen: s.frontmatterOpen,
		restoreTabs: s.restoreTabs,
		clock24: s.clock24,
		theme: s.theme,
		motion: s.motion,
		keymapOverrides: s.keymapOverrides,
		prReviewInstructions: s.prReviewInstructions,
		terminalFont: s.terminalFont,
		terminalFontSize: s.terminalFontSize,
		terminalLineHeight: s.terminalLineHeight,
		terminalCursor: s.terminalCursor,
		showStatusBar: s.showStatusBar,
	};
}
