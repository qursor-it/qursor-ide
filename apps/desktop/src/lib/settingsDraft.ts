import { type ShortcutAction, SHORTCUT_SPECS, mergeKeymap } from '@lib/keymap';
import type { Prefs } from '@store/prefsStore';
import type { QuitSessions, TaskbarWidgetConfig, UpdateChannel } from '@locus/types';
import { sameWidget, thresholdSetting } from '@lib/taskbarWidget';

/**
 * The settings modal's draft, and what is different about it (F11).
 *
 * Pure on purpose. An explicit Save makes two things load-bearing — the button
 * is the unsaved-changes indicator, and a dot marks which nav section holds an
 * edit — and both are answers to "how does this draft differ from what is
 * saved". That question is worth pinning in vitest rather than discovering in a
 * browser, so the modal keeps the state and this file does the thinking.
 */

/** The nav, in order. **Appearance arrived 2026-08-29 with the clock setting**,
 *  which is what the "absent until it has content" rule was waiting for; the
 *  theme joined it with item 32 (#28). **Advanced arrived 2026-09-23 with the update
 *  channel** (ADR-0064), for the same reason. **Terminal arrived 2026-10-15**
 *  (ADR-0082), when the terminal's font, size, line height and cursor became
 *  settings. */
export const SETTINGS_SECTIONS = [
	'appearance',
	// Beside Appearance because it is the same kind of setting — how the app
	// looks, set once — but its own section: four controls and a preview are a
	// page, not a row (ADR-0082).
	'terminal',
	// After Appearance because both are app-wide chrome you set once, and before
	// the sections that are about the agent (F28).
	'keyboard',
	// Was `claude` until F30 made it one card per agent; `?settings=claude`
	// still resolves here — see `settingsSectionOf`.
	'agents',
	'profiles',
	'editor',
	'confirmations',
	'sessions',
	// After Sessions: plan limits and the status bar, set once like the rest.
	'usage',
	'routines',
	// Pull requests (F31) are daily use like routines, so before the set-once
	// Advanced.
	'pulls',
	// Project Intelligence (F33, ADR-0084): opt-in and used on demand, so after
	// the sections about daily use. **It holds no value in `SettingsValues`**, like
	// `profiles`: the switch writes as you click, so it can never be dirty.
	'intelligence',
	// After everything about daily use and before About: the update channel is
	// set once, if ever, and About is where its effect is read.
	'advanced',
	// **Last, and it edits nothing** (F29). Like `profiles` it holds no value in
	// `SettingsValues`, so it is absent from `SECTION_FOR`, can never be dirty
	// and never shows a dot — and a table of contents puts the section that sets
	// nothing at the bottom.
	'about',
] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Validates `?settings=`, so a hand-edited URL cannot open a section that
 *  doesn't exist — the same rule `?file=`'s `diff` mode follows. */
export function isSettingsSection(value: unknown): value is SettingsSection {
	return typeof value === 'string' && SETTINGS_SECTIONS.includes(value as SettingsSection);
}

/** `?settings=` as a section, honouring the one alias: `claude` was the
 *  section's name before F30 and every link that used it still opens the
 *  agents cards rather than falling back to the first section. */
export function settingsSectionOf(value: unknown): SettingsSection | undefined {
	if (value === 'claude') return 'agents';
	return isSettingsSection(value) ? value : undefined;
}

/**
 * Everything the modal edits: the renderer's preferences plus the one value
 * that lives in SQLite because Rust reads it.
 *
 * `claudeBinary` is the text field verbatim, empty for "no override" — see
 * `binaryOverride` for why empty is not the same as a value.
 */
export interface SettingsValues extends Prefs {
	claudeBinary: string;
	/** The same for `codex` (F30). One field per agent, like one `SettingKey`
	 *  variant per agent. */
	codexBinary: string;
	opencodeBinary: string;
	/** Both are SQLite settings for the same reason the binary path is: **Rust**
	 *  reads them — `RoutineRunner` does, on every tick (F22, ADR-0013). Held as
	 *  the text of their fields, so a half-typed number is a draft rather than a
	 *  parse failure, and normalised on the way out. */
	routinesCatchupHours: string;
	routinesMaxConcurrent: string;
	/** Minutes before an idle finished session is suspended (the core reads it
	 *  every tick); blank is the default, 15, and 0 is never. */
	sessionSuspendMinutes: string;
	/** What quitting with live agent sessions does; Rust reads it at the close. */
	quitSessions: QuitSessions;
	/** The update channel (F14, ADR-0064). SQLite for the same reason: the
	 *  update check runs in Rust and reads it there. */
	updateChannel: UpdateChannel;
	/** Desktop notifications for a session that wants you (F32). SQLite for the
	 *  same reason as the channel: Rust sends them and reads it there. */
	desktopNotifications: boolean;
	confirmAgentDelegations: boolean;
	/** The usage monitor's three Rust-read switches. The endpoint is opt-in;
	 *  the taskbar widget and the status-line forwarding are on by default. */
	usageClaudeEndpoint: boolean;
	usageTaskbarWidget: boolean;
	usageStatusLine: boolean;
	/** The two colour thresholds, as the text of their fields: blank is the
	 *  default (70 and 90). SQLite, because the taskbar widget reads them in Rust. */
	usageWarnPercent: string;
	usageCriticalPercent: string;
	/** The widget's layout (Windows). A file Rust owns, edited as one object and
	 *  saved through its own command. */
	taskbarWidget: TaskbarWidgetConfig;
}

/** A stored channel as a channel: anything but `alpha` is stable, the rule
 *  Rust's `Channel::parse` applies to the same row. */
export function channelOf(value: string | null | undefined): UpdateChannel {
	return value === 'alpha' ? 'alpha' : 'stable';
}

/** The row to write for a channel: stable is the absence of one, so an install
 *  that switches back leaves the table as it was before it ever switched. */
export function channelSetting(channel: UpdateChannel): string | null {
	return channel === 'alpha' ? 'alpha' : null;
}

/** A stored quit choice: anything but `keep` or `stop` asks, as Rust reads it,
 *  and so does `keep` where the core cannot outlive the app (off Windows). */
export function quitSessionsOf(
	value: string | null | undefined,
	keepSupported: boolean,
): QuitSessions {
	if (value === 'keep') return keepSupported ? 'keep' : 'ask';
	return value === 'stop' ? 'stop' : 'ask';
}

/** The row to write for a quit choice: ask is the absence of one. */
export function quitSessionsSetting(choice: QuitSessions): string | null {
	return choice === 'ask' ? null : choice;
}

/** An opt-out usage row as a switch: anything but `off` is on, like
 *  `desktopNotificationsOf`. */
export function usageOnByDefault(value: string | null | undefined): boolean {
	return value !== 'off';
}

/** The row to write for an opt-out usage switch: on is the absence of one. */
export function usageOffSetting(on: boolean): string | null {
	return on ? null : 'off';
}

/** The opt-in Claude endpoint row as a switch: only `on` is on. */
export function usageEndpointOf(value: string | null | undefined): boolean {
	return value === 'on';
}

/** The row to write for the endpoint: off is the absence of one. */
export function usageEndpointSetting(on: boolean): string | null {
	return on ? 'on' : null;
}

/** **`profiles` holds no value in `SettingsValues`, deliberately.** It is the one
 *  section that writes as you click rather than into the draft, so it can never
 *  be dirty and never has a dot — see `ProfilesSection`. `dirtySections` is a
 *  function of the draft, so a section absent from `SECTION_FOR` simply never
 *  appears in its answer. */

/** Which section each value belongs to. A `Record` over the keys rather than a
 *  list per section, so a preference added to `SettingsValues` and not placed
 *  in a section is a type error rather than a row nobody can find. */
export const SECTION_FOR: Record<keyof SettingsValues, SettingsSection> = {
	claudeBinary: 'agents',
	codexBinary: 'agents',
	opencodeBinary: 'agents',
	diffInline: 'editor',
	frontmatterOpen: 'editor',
	confirmCloseSession: 'confirmations',
	confirmCloseMiddleClick: 'confirmations',
	confirmAgentDelegations: 'confirmations',
	restoreTabs: 'sessions',
	sessionSuspendMinutes: 'sessions',
	quitSessions: 'sessions',
	desktopNotifications: 'sessions',
	routinesCatchupHours: 'routines',
	routinesMaxConcurrent: 'routines',
	updateChannel: 'advanced',
	clock24: 'appearance',
	theme: 'appearance',
	motion: 'appearance',
	showStatusBar: 'usage',
	usageClaudeEndpoint: 'usage',
	usageTaskbarWidget: 'usage',
	usageStatusLine: 'usage',
	usageWarnPercent: 'usage',
	usageCriticalPercent: 'usage',
	taskbarWidget: 'usage',
	terminalFont: 'terminal',
	terminalFontSize: 'terminal',
	terminalLineHeight: 'terminal',
	terminalCursor: 'terminal',
	keymapOverrides: 'keyboard',
	prReviewInstructions: 'pulls',
};

/**
 * What the override field means once the whitespace is taken off: a path, or
 * `null` for "keep probing".
 *
 * **`null` rather than `''`**, because that is the distinction `set_setting`
 * turns into a deleted row. An empty string would be a *set* value that happens
 * to be empty, and the three-tier probe would never run again.
 */
export function binaryOverride(text: string): string | null {
	const trimmed = text.trim();
	return trimmed === '' ? null : trimmed;
}

/**
 * A numeric settings field on its way to the table: the digits, or `null` for
 * "unset, use the default".
 *
 * Same distinction `binaryOverride` draws and for the same reason — `null` is
 * what `set_setting` turns into a deleted row, and an empty string would be a
 * *set* value that parses as nothing. Anything that is not a whole number in
 * range is treated as unset rather than written, so a stray keystroke cannot
 * turn the concurrency cap into `NaN`.
 */
function numericSetting(text: string, min: number, max: number): string | null {
	const trimmed = text.trim();
	if (trimmed === '') return null;
	const n = Number(trimmed);
	if (!Number.isInteger(n) || n < min || n > max) return null;
	return String(n);
}

/**
 * The sections holding an edit, in nav order.
 *
 * The override is compared **normalised**, so trailing whitespace in a text
 * field is not a change — otherwise a cursor left in the wrong place enables
 * Save and writes a path with a space on the end.
 */
export function dirtySections(
	saved: SettingsValues,
	draft: SettingsValues,
): readonly SettingsSection[] {
	const dirty = new Set<SettingsSection>();
	for (const key of Object.keys(SECTION_FOR) as (keyof SettingsValues)[]) {
		if (!sameValue(saved, draft, key)) dirty.add(SECTION_FOR[key]);
	}
	return SETTINGS_SECTIONS.filter((section) => dirty.has(section));
}

/** Anything at all changed — what enables Save, and what makes click-outside
 *  refuse to dismiss. */
export function isDirty(saved: SettingsValues, draft: SettingsValues): boolean {
	return dirtySections(saved, draft).length > 0;
}

/** The numeric settings' bounds, in one place because the modal writes them
 *  and this file compares them. Zero hours means "never run late"; one is the
 *  smallest cap that is still a cap; zero suspend minutes means "never suspend". */
export const CATCHUP = (text: string) => numericSetting(text, 0, 168);
export const CONCURRENT = (text: string) => numericSetting(text, 1, 16);
export const SUSPEND_MINUTES = (text: string) => numericSetting(text, 0, 1440);

function sameValue(
	saved: SettingsValues,
	draft: SettingsValues,
	key: keyof SettingsValues,
): boolean {
	if (key === 'claudeBinary' || key === 'codexBinary' || key === 'opencodeBinary') {
		return binaryOverride(saved[key]) === binaryOverride(draft[key]);
	}
	// Normalised for the same reason: `6 ` and `6` are the same setting, and a
	// cursor left in the wrong place must not enable Save.
	if (key === 'routinesCatchupHours') {
		return CATCHUP(saved.routinesCatchupHours) === CATCHUP(draft.routinesCatchupHours);
	}
	if (key === 'routinesMaxConcurrent') {
		return CONCURRENT(saved.routinesMaxConcurrent) === CONCURRENT(draft.routinesMaxConcurrent);
	}
	if (key === 'sessionSuspendMinutes') {
		return (
			SUSPEND_MINUTES(saved.sessionSuspendMinutes) === SUSPEND_MINUTES(draft.sessionSuspendMinutes)
		);
	}
	// Normalised like the routines' fields: `85 ` and `85` are one setting.
	if (key === 'usageWarnPercent' || key === 'usageCriticalPercent') {
		return thresholdSetting(saved[key]) === thresholdSetting(draft[key]);
	}
	if (key === 'taskbarWidget') return sameWidget(saved.taskbarWidget, draft.taskbarWidget);
	// Trimmed like the binary paths: a trailing newline is not an edit.
	if (key === 'prReviewInstructions') {
		return saved.prReviewInstructions.trim() === draft.prReviewInstructions.trim();
	}
	// Compared as the map each side *produces*, not as two objects: a row set
	// back to the chord it already had is not an edit, and neither is the same
	// override written twice. Object identity would mark the section dirty the
	// moment the draft was copied.
	if (key === 'keymapOverrides') {
		const a = mergeKeymap(saved.keymapOverrides);
		const b = mergeKeymap(draft.keymapOverrides);
		return SHORTCUT_SPECS.every((spec: { action: ShortcutAction }) => {
			return a[spec.action] === b[spec.action];
		});
	}
	return saved[key] === draft[key];
}
