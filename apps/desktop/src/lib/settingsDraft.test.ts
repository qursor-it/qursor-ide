import { describe, expect, it } from 'vitest';
import { DEFAULT_TASKBAR_WIDGET } from './taskbarWidget';
import {
	binaryOverride,
	CATCHUP,
	channelOf,
	channelSetting,
	CONCURRENT,
	dirtySections,
	isDirty,
	isSettingsSection,
	quitSessionsOf,
	quitSessionsSetting,
	settingsSectionOf,
	SECTION_FOR,
	SETTINGS_SECTIONS,
	SUSPEND_MINUTES,
	type SettingsValues,
	usageEndpointOf,
	usageEndpointSetting,
	usageOffSetting,
	usageOnByDefault,
} from './settingsDraft';

const SAVED: SettingsValues = {
	claudeBinary: '',
	codexBinary: '',
	opencodeBinary: '',
	routinesCatchupHours: '',
	routinesMaxConcurrent: '',
	updateChannel: 'stable',
	clock24: true,
	theme: 'system',
	motion: 'system',
	diffInline: false,
	confirmCloseSession: true,
	confirmCloseMiddleClick: true,
	frontmatterOpen: true,
	restoreTabs: true,
	sessionSuspendMinutes: '',
	quitSessions: 'ask',
	desktopNotifications: true,
	confirmAgentDelegations: true,
	keymapOverrides: {},
	prReviewInstructions: '',
	terminalFont: 'jetbrains',
	terminalFontSize: 13,
	terminalLineHeight: 1,
	terminalCursor: 'bar',
	showStatusBar: true,
	usageClaudeEndpoint: false,
	usageTaskbarWidget: true,
	usageStatusLine: true,
	usageWarnPercent: '',
	usageCriticalPercent: '',
	taskbarWidget: DEFAULT_TASKBAR_WIDGET,
};

describe('isSettingsSection', () => {
	it('accepts every section in the nav', () => {
		for (const section of SETTINGS_SECTIONS) expect(isSettingsSection(section)).toBe(true);
	});

	it('puts Terminal straight after Appearance', () => {
		expect(SETTINGS_SECTIONS.indexOf('terminal')).toBe(SETTINGS_SECTIONS.indexOf('appearance') + 1);
		expect(settingsSectionOf('terminal')).toBe('terminal');
	});

	it('resolves the old claude section to agents and nothing else', () => {
		// F30 renamed the section; links that say `?settings=claude` still open
		// the agents cards rather than falling back to the first section.
		expect(settingsSectionOf('claude')).toBe('agents');
		expect(settingsSectionOf('agents')).toBe('agents');
		expect(settingsSectionOf('network')).toBeUndefined();
		expect(isSettingsSection('claude')).toBe(false);
	});

	it('rejects a hand-edited URL asking for something else', () => {
		// `appearance`, then `advanced`, used to be the example here, because
		// each was the section that did not exist yet. Both do now, so the
		// example moves to one that still doesn't.
		expect(isSettingsSection('network')).toBe(false);
		expect(isSettingsSection('')).toBe(false);
		expect(isSettingsSection(undefined)).toBe(false);
		expect(isSettingsSection(3)).toBe(false);
	});
});

describe('binaryOverride', () => {
	it('is null for an empty field, which is what deletes the row', () => {
		expect(binaryOverride('')).toBeNull();
		// Whitespace is empty too: an all-spaces value would be a *set* setting
		// that no probe could recover from.
		expect(binaryOverride('   ')).toBeNull();
	});

	it('trims a pasted path', () => {
		expect(binaryOverride('  /opt/homebrew/bin/claude\n')).toBe('/opt/homebrew/bin/claude');
	});
});

describe('dirtySections', () => {
	it('puts the desktop notifications switch in Sessions', () => {
		const draft: SettingsValues = { ...SAVED, desktopNotifications: false };
		expect(dirtySections(SAVED, draft)).toEqual(['sessions']);
	});

	it('marks usage dirty for each of its four switches', () => {
		for (const key of [
			'showStatusBar',
			'usageClaudeEndpoint',
			'usageTaskbarWidget',
			'usageStatusLine',
		] as const) {
			const draft: SettingsValues = { ...SAVED, [key]: !SAVED[key] };
			expect(dirtySections(SAVED, draft)).toEqual(['usage']);
		}
	});

	it('reads and writes the usage rows the way Rust does', () => {
		// Opt-out rows: anything but `off` is on, and on is the absence of a row.
		expect(usageOnByDefault(null)).toBe(true);
		expect(usageOnByDefault('off')).toBe(false);
		expect(usageOffSetting(true)).toBeNull();
		expect(usageOffSetting(false)).toBe('off');
		// The endpoint is opt-in: only `on` is on.
		expect(usageEndpointOf(null)).toBe(false);
		expect(usageEndpointOf('on')).toBe(true);
		expect(usageEndpointSetting(true)).toBe('on');
		expect(usageEndpointSetting(false)).toBeNull();
	});

	it('marks usage dirty for the thresholds and the widget layout', () => {
		expect(dirtySections(SAVED, { ...SAVED, usageWarnPercent: '60' })).toEqual(['usage']);
		const draft = {
			...SAVED,
			taskbarWidget: { ...SAVED.taskbarWidget, layout: 'inline' as const },
		};
		expect(dirtySections(SAVED, draft)).toEqual(['usage']);
	});

	it('does not call a blank threshold, or its default typed out, a change only by whitespace', () => {
		const saved = { ...SAVED, usageWarnPercent: '60' };
		expect(isDirty(saved, { ...saved, usageWarnPercent: ' 60 ' })).toBe(false);
		// Blank and an invalid number both write nothing, so they are the same row.
		expect(isDirty(SAVED, { ...SAVED, usageWarnPercent: 'abc' })).toBe(false);
	});

	it('reports nothing for an untouched draft', () => {
		expect(dirtySections(SAVED, { ...SAVED })).toEqual([]);
		expect(isDirty(SAVED, { ...SAVED })).toBe(false);
	});

	it('places every value in exactly one section', () => {
		for (const key of Object.keys(SECTION_FOR) as (keyof SettingsValues)[]) {
			const draft: SettingsValues = { ...SAVED };
			// Flip whatever it is: booleans invert, the text fields get a value.
			if (key === 'claudeBinary') draft.claudeBinary = '/usr/local/bin/claude';
			else if (key === 'codexBinary') draft.codexBinary = '/usr/local/bin/codex';
			else if (key === 'opencodeBinary') draft.opencodeBinary = '/usr/local/bin/opencode';
			else if (key === 'routinesCatchupHours') draft.routinesCatchupHours = '12';
			else if (key === 'routinesMaxConcurrent') draft.routinesMaxConcurrent = '4';
			else if (key === 'sessionSuspendMinutes') draft.sessionSuspendMinutes = '30';
			else if (key === 'keymapOverrides') draft.keymapOverrides = { openSettings: null };
			else if (key === 'prReviewInstructions') draft.prReviewInstructions = 'Focus on tests.';
			else if (key === 'updateChannel') draft.updateChannel = 'alpha';
			else if (key === 'quitSessions') draft.quitSessions = 'stop';
			else if (key === 'theme') draft.theme = 'light';
			else if (key === 'terminalFont') draft.terminalFont = 'consolas';
			else if (key === 'terminalFontSize') draft.terminalFontSize = 16;
			else if (key === 'terminalLineHeight') draft.terminalLineHeight = 1.2;
			else if (key === 'terminalCursor') draft.terminalCursor = 'block';
			else if (key === 'usageWarnPercent') draft.usageWarnPercent = '60';
			else if (key === 'usageCriticalPercent') draft.usageCriticalPercent = '85';
			else if (key === 'taskbarWidget')
				draft.taskbarWidget = { ...SAVED.taskbarWidget, fontPx: 14 };
			else if (key === 'motion') draft.motion = 'off';
			else draft[key] = !SAVED[key];
			expect(dirtySections(SAVED, draft)).toEqual([SECTION_FOR[key]]);
		}
	});

	it('marks pulls dirty for review instructions, but not for trailing whitespace', () => {
		const saved: SettingsValues = { ...SAVED, prReviewInstructions: 'Focus on tests.' };
		expect(dirtySections(saved, { ...saved, prReviewInstructions: 'Focus on docs.' })).toEqual([
			'pulls',
		]);
		expect(isDirty(saved, { ...saved, prReviewInstructions: 'Focus on tests.\n ' })).toBe(false);
	});

	it('reports both confirm switches under the one section', () => {
		const draft: SettingsValues = {
			...SAVED,
			confirmCloseSession: false,
			confirmCloseMiddleClick: false,
		};
		expect(dirtySections(SAVED, draft)).toEqual(['confirmations']);
	});

	it('returns sections in nav order rather than edit order', () => {
		const draft: SettingsValues = {
			...SAVED,
			restoreTabs: false,
			claudeBinary: '/usr/local/bin/claude',
			diffInline: true,
		};
		expect(dirtySections(SAVED, draft)).toEqual(['agents', 'editor', 'sessions']);
	});

	it('does not call whitespace around an unchanged path a change', () => {
		const saved: SettingsValues = { ...SAVED, claudeBinary: '/usr/local/bin/claude' };
		const draft: SettingsValues = { ...saved, claudeBinary: ' /usr/local/bin/claude ' };
		// Otherwise a cursor left in the wrong place enables Save and writes a
		// path with a space on the end.
		expect(isDirty(saved, draft)).toBe(false);
	});

	it('sees clearing an override as a change', () => {
		const saved: SettingsValues = { ...SAVED, claudeBinary: '/usr/local/bin/claude' };
		expect(dirtySections(saved, { ...saved, claudeBinary: '' })).toEqual(['agents']);
	});
});

describe('the routine settings', () => {
	it('is null for an empty field, which is what deletes the row', () => {
		expect(CATCHUP('')).toBeNull();
		expect(CONCURRENT('  ')).toBeNull();
	});

	it('refuses anything that is not a whole number in range', () => {
		// A stray keystroke must not reach the runner as a cap of NaN.
		expect(CONCURRENT('lots')).toBeNull();
		expect(CONCURRENT('0')).toBeNull();
		expect(CONCURRENT('2.5')).toBeNull();
		expect(CATCHUP('-1')).toBeNull();
		expect(CATCHUP('999')).toBeNull();
	});

	it('keeps zero hours, which is a real answer', () => {
		// "Never run late" is a setting, not an absence of one.
		expect(CATCHUP('0')).toBe('0');
		expect(CATCHUP(' 6 ')).toBe('6');
		expect(CONCURRENT('4')).toBe('4');
	});

	it('does not call whitespace a change', () => {
		const saved: SettingsValues = { ...SAVED, routinesMaxConcurrent: '3' };
		expect(isDirty(saved, { ...saved, routinesMaxConcurrent: ' 3 ' })).toBe(false);
		expect(isDirty(saved, { ...saved, routinesMaxConcurrent: '4' })).toBe(true);
	});
});

describe('the session suspend setting', () => {
	it('keeps zero, which is never, and refuses what is not a whole number in range', () => {
		expect(SUSPEND_MINUTES('')).toBeNull();
		expect(SUSPEND_MINUTES('0')).toBe('0');
		expect(SUSPEND_MINUTES(' 15 ')).toBe('15');
		expect(SUSPEND_MINUTES('-1')).toBeNull();
		expect(SUSPEND_MINUTES('abc')).toBeNull();
		expect(SUSPEND_MINUTES('1441')).toBeNull();
	});

	it('is a change in the sessions section, but not for whitespace', () => {
		const saved: SettingsValues = { ...SAVED, sessionSuspendMinutes: '15' };
		expect(dirtySections(saved, { ...saved, sessionSuspendMinutes: '0' })).toEqual(['sessions']);
		expect(isDirty(saved, { ...saved, sessionSuspendMinutes: ' 15 ' })).toBe(false);
	});
});

describe('the quit choice', () => {
	it('reads keep and stop, and anything else as ask, as Rust does', () => {
		expect(quitSessionsOf('keep', true)).toBe('keep');
		expect(quitSessionsOf('stop', true)).toBe('stop');
		expect(quitSessionsOf(null, true)).toBe('ask');
		expect(quitSessionsOf('kill', true)).toBe('ask');
	});

	it('reads keep as ask where the core cannot outlive the app', () => {
		expect(quitSessionsOf('keep', false)).toBe('ask');
		expect(quitSessionsOf('stop', false)).toBe('stop');
	});

	it('writes ask as no row at all', () => {
		expect(quitSessionsSetting('ask')).toBeNull();
		expect(quitSessionsSetting('keep')).toBe('keep');
		expect(quitSessionsSetting('stop')).toBe('stop');
	});

	it('is a change in the sessions section', () => {
		expect(dirtySections(SAVED, { ...SAVED, quitSessions: 'stop' })).toEqual(['sessions']);
	});
});

describe('the keyboard section', () => {
	it('is dirty when a binding moves', () => {
		const draft: SettingsValues = { ...SAVED, keymapOverrides: { openSettings: 'Mod+Shift+P' } };
		expect(dirtySections(SAVED, draft)).toEqual(['keyboard']);
	});

	it('is dirty when a binding is cleared', () => {
		const draft: SettingsValues = { ...SAVED, keymapOverrides: { openSettings: null } };
		expect(isDirty(SAVED, draft)).toBe(true);
	});

	// Compared as the map each side produces, not as two objects: an override
	// that restates the shipped chord has changed nothing, and a draft copy must
	// not read as an edit.
	it('is clean when an override only restates the default', () => {
		const draft: SettingsValues = { ...SAVED, keymapOverrides: { openSettings: 'Mod+,' } };
		expect(isDirty(SAVED, draft)).toBe(false);
	});
});

describe('update channel', () => {
	it('reads anything but alpha as stable, as Rust does', () => {
		expect(channelOf('alpha')).toBe('alpha');
		expect(channelOf(null)).toBe('stable');
		expect(channelOf('nightly')).toBe('stable');
	});

	it('writes stable as no row at all', () => {
		expect(channelSetting('stable')).toBeNull();
		expect(channelSetting('alpha')).toBe('alpha');
	});
});
