import { ChatDefaults } from './ChatDefaults';
import { EditorChoices, SettingChoices, StepControls } from './SettingChoices';
import { formatClock } from '@lib/cron';
import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	IconButton,
	Input,
	Label,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	SettingRow,
	Switch,
	Textarea,
} from '@locus/ui';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRecordingStore } from '@store/recordingStore';
import {
	Check,
	Search,
	Monitor,
	Wrench,
	SquareTerminal,
	Keyboard,
	Bot,
	UserRound,
	CodeXml,
	Minus,
	Plus,
	FlaskConical,
	ShieldCheck,
	PanelsTopLeft,
	ChartNoAxesColumn,
	GitPullRequest,
	Sparkles,
	SlidersHorizontal,
	Info,
	X,
} from 'lucide-react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { AboutSection } from '@components/settings/AboutSection';
import { AgentsSection, BINARY_KEY, type BinaryProbe } from '@components/settings/AgentsSection';
import { IntelligenceSection } from '@components/settings/IntelligenceSection';
import { KeyboardSection } from '@components/settings/KeyboardSection';
import { ToolsSection } from '@components/settings/ToolsSection';
import { ProfilesSection } from '@components/settings/ProfilesSection';
import { TaskbarWidgetSettings } from '@components/settings/TaskbarWidgetSettings';
import { desktopNotificationsOf, desktopNotificationsSetting } from '@lib/attention';
import { formatError } from '@lib/errors';
import { isWindows } from '@lib/platform';
import { queryKeys } from '@lib/queryKeys';
import {
	binaryOverride,
	channelOf,
	channelSetting,
	dirtySections,
	quitSessionsOf,
	quitSessionsSetting,
	usageEndpointOf,
	usageEndpointSetting,
	usageOffSetting,
	usageOnByDefault,
	SETTINGS_SECTIONS,
	SUSPEND_MINUTES,
	type SettingsSection,
	type SettingsValues,
} from '@lib/settingsDraft';
import {
	FONT_SIZE_RANGE,
	LINE_HEIGHT_RANGE,
	TERMINAL_CURSORS,
	TERMINAL_FONTS,
	type TerminalCursor,
	type TerminalFontId,
	terminalOptions,
} from '@lib/monoFont';
import { cmd } from '@lib/tauri';
import {
	DEFAULT_TASKBAR_WIDGET,
	sameWidget,
	thresholdError,
	thresholdSetting,
} from '@lib/taskbarWidget';
import { parseThresholds } from '@lib/usage';
import { useUsageStore } from '@store/usageStore';
import { MOTION_PREFS } from '@lib/motion';
import { THEME_PREFS } from '@lib/theme';
import './settings.css';
import { currentPrefs, type Prefs, usePrefsStore } from '@store/prefsStore';
import { useUpdater } from '@hooks/useUpdater';
import type { AgentId, QuitSessions, UpdateChannel } from '@locus/types';
import { OpenCodeGoKey } from './OpenCodeGoKey';
import { AGENTS } from '@lib/agents';
import { DEFAULT_PR_REVIEW_INSTRUCTIONS } from '@lib/prReviewPrompt';

const SECTION_LABELS: Record<SettingsSection, string> = {
	appearance: 'Appearance',
	terminal: 'Terminal',
	keyboard: 'Keyboard',
	agents: 'Agents',
	profiles: 'Profiles',
	tools: 'Tools',
	editor: 'Editor',
	confirmations: 'Confirmations',
	sessions: 'Sessions',
	usage: 'Usage',
	pulls: 'Pull requests',
	intelligence: 'Intelligence',
	advanced: 'Advanced',
	about: 'About',
};

const groups = ['Interface', 'Workspace', 'Automation', 'Application'] as const;
const navigation = {
	appearance: [0, Monitor, 'theme light dark system animations motion clock time'],
	terminal: [0, SquareTerminal, 'font size line height cursor'],
	keyboard: [0, Keyboard, 'shortcuts bindings hotkeys'],
	agents: [1, Bot, 'claude codex opencode binary path api key'],
	profiles: [1, UserRound, 'environment variables secrets vault'],
	tools: [1, Wrench, 'mcp servers skills codex claude'],
	editor: [1, CodeXml, 'diff inline markdown frontmatter'],
	confirmations: [1, ShieldCheck, 'ask closing tab delegated session'],
	sessions: [1, PanelsTopLeft, 'restore tabs desktop notifications suspend idle quit'],
	usage: [1, ChartNoAxesColumn, 'limits status bar taskbar thresholds'],
	pulls: [2, GitPullRequest, 'pr review instructions'],
	intelligence: [2, Sparkles, 'index memory'],
	advanced: [3, SlidersHorizontal, 'update channel'],
	about: [3, Info, 'version restart'],
} as const satisfies Record<SettingsSection, readonly [number, typeof Monitor, string]>;

interface SettingsModalProps {
	/** Which section is showing, or null for closed. Driven by `?settings=`. */
	section: SettingsSection | null;
	onSection: (section: SettingsSection) => void;
	onClose: () => void;
}

/**
 * The settings surface (specs/05-features.md F11, Q24).
 *
 * A **medium modal driven by the URL**: the session stays visible behind it,
 * Esc dismisses it, and `?settings=` gives deep links, reload survival and
 * browser-back-closes. Nav in a left column rather than a tab strip, because
 * Appearance and Advanced arrive later and a table of contents grows downwards
 * where a horizontal strip reflows.
 *
 * Split in two on purpose: this component is the shell, and the draft it edits
 * lives in `SettingsForm` below, which mounts only once the saved values are in
 * hand. So "cancel discards" is unmounting rather than a reset somebody has to
 * remember to write, and there is no frame in which the form shows defaults it
 * would then correct.
 */
export function SettingsModal({ section, onSection, onClose }: SettingsModalProps) {
	// Read during an event Radix owns, written by the form as it renders. A ref
	// rather than state: nothing on screen depends on it, and making it state
	// would re-render the shell on every keystroke in the form below it.
	const dirtyRef = useRef(false);

	// The one saved value that is not in `prefsStore`: Rust reads it, so it lives
	// in SQLite and arrives asynchronously (ADR-0013).
	// The saved values that are not in `prefsStore`: Rust reads them, so they
	// live in SQLite and arrive asynchronously (ADR-0013). One query for the
	// three of them, because the form mounts only once they are all in hand and
	// three pending states would be three ways to show a default first.
	const sqlite = useQuery({
		queryKey: queryKeys.setting('claudeBinaryPath'),
		queryFn: async () => ({
			claudeBinary: (await cmd.getSetting('claudeBinaryPath')) ?? '',
			codexBinary: (await cmd.getSetting('codexBinaryPath')) ?? '',
			opencodeBinary: (await cmd.getSetting('openCodeBinaryPath')) ?? '',
			sessionSuspendMinutes: (await cmd.getSetting('sessionSuspendMinutes')) ?? '',
			quitSessions: quitSessionsOf(await cmd.getSetting('quitSessions'), isWindows()),
			updateChannel: channelOf(await cmd.getSetting('updateChannel')),
			desktopNotifications: desktopNotificationsOf(await cmd.getSetting('desktopNotifications')),
			confirmAgentDelegations: (await cmd.getSetting('confirmAgentDelegations')) !== 'off',
			usageClaudeEndpoint: usageEndpointOf(await cmd.getSetting('usageClaudeEndpoint')),
			usageTaskbarWidget: usageOnByDefault(await cmd.getSetting('usageTaskbarWidget')),
			usageStatusLine: usageOnByDefault(await cmd.getSetting('usageStatusLine')),
			usageWarnPercent: (await cmd.getSetting('usageWarnPercent')) ?? '',
			usageCriticalPercent: (await cmd.getSetting('usageCriticalPercent')) ?? '',
			taskbarWidget: await cmd.getTaskbarWidgetConfig(),
		}),
		staleTime: Number.POSITIVE_INFINITY,
		retry: false,
		enabled: section !== null,
	});

	if (!section) return null;

	return (
		<Dialog
			open
			onOpenChange={(next) => {
				if (!next) onClose();
			}}
		>
			<DialogContent
				data-testid="settings-modal"
				hideClose
				aria-describedby={undefined}
				className="flex h-[41.75rem] max-h-[92vh] w-[58.75rem] max-w-[94vw] flex-col gap-0 overflow-hidden p-0"
				// **Click-outside does nothing while dirty.** It is the one dismissal
				// you trigger by accident, reaching for the terminal behind the modal —
				// unlike Esc and Cancel, which are deliberate and discard in silence.
				// The guard lives here rather than in the form because Radix asks the
				// content, so the form reports its dirty state up through a ref-free
				// piece of state.
				onPointerDownOutside={(e) => {
					if (dirtyRef.current) e.preventDefault();
				}}
				onInteractOutside={(e) => {
					if (dirtyRef.current) e.preventDefault();
				}}
			>
				<DialogTitle className="sr-only">Settings</DialogTitle>

				{sqlite.isPending ? (
					<p className="flex flex-1 items-center justify-center text-muted-foreground text-sm">
						Loading…
					</p>
				) : (
					<SettingsForm
						section={section}
						onSection={onSection}
						onClose={onClose}
						savedSqlite={
							sqlite.data ?? {
								claudeBinary: '',
								codexBinary: '',
								opencodeBinary: '',
								sessionSuspendMinutes: '',
								quitSessions: 'ask',
								updateChannel: 'stable',
								desktopNotifications: true,
								confirmAgentDelegations: true,
								usageClaudeEndpoint: false,
								usageTaskbarWidget: true,
								usageStatusLine: true,
								usageWarnPercent: '',
								usageCriticalPercent: '',
								taskbarWidget: DEFAULT_TASKBAR_WIDGET,
							}
						}
						dirtyRef={dirtyRef}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

interface SettingsFormProps {
	section: SettingsSection;
	onSection: (section: SettingsSection) => void;
	onClose: () => void;
	savedSqlite: Pick<
		SettingsValues,
		| 'claudeBinary'
		| 'codexBinary'
		| 'opencodeBinary'
		| 'sessionSuspendMinutes'
		| 'quitSessions'
		| 'updateChannel'
		| 'desktopNotifications'
		| 'confirmAgentDelegations'
		| 'usageClaudeEndpoint'
		| 'usageTaskbarWidget'
		| 'usageStatusLine'
		| 'usageWarnPercent'
		| 'usageCriticalPercent'
		| 'taskbarWidget'
	>;
	/** Where the shell reads "is there an edit" from, for its click-outside
	 *  guard. The form is the only thing that knows. */
	dirtyRef: RefObject<boolean>;
}

function SettingsForm({ section, onSection, onClose, savedSqlite, dirtyRef }: SettingsFormProps) {
	// F11: compare edits against the last successful save in this dialog.
	const [saved, setSaved] = useState<SettingsValues>(() => ({ ...currentPrefs(), ...savedSqlite }));
	const [draft, setDraft] = useState<SettingsValues>(saved);
	const [customReview, setCustomReview] = useState(!!saved.prReviewInstructions.trim());
	const [reviewBackup, setReviewBackup] = useState(saved.prReviewInstructions);
	const thresholds = parseThresholds(draft.usageWarnPercent, draft.usageCriticalPercent);
	const suspension = Number(SUSPEND_MINUTES(draft.sessionSuspendMinutes) ?? 15);
	const exampleStart = formatClock(14, 30, draft.clock24);
	const end = 14 * 60 + 30 + suspension;
	const suspendTime =
		formatClock(Math.floor(end / 60) % 24, end % 60, draft.clock24) +
		(end >= 1440 ? ' the next day' : '');
	// One probe per agent (F30): a bad Codex path must not block Save because
	// of a Claude answer, and vice versa.
	const [probes, setProbes] = useState<Partial<Record<AgentId, BinaryProbe | null>>>({});
	const [justSaved, setJustSaved] = useState(false);
	useEffect(() => {
		if (!justSaved) return;
		const timer = window.setTimeout(() => setJustSaved(false), 2000);
		return () => window.clearTimeout(timer);
	}, [justSaved, saved]);
	const [saving, setSaving] = useState(false);
	const [failure, setFailure] = useState<string | null>(null);
	const applyPrefs = usePrefsStore((s) => s.applyPrefs);
	const queryClient = useQueryClient();
	const { checkNow } = useUpdater();

	const search = useRef<HTMLInputElement>(null);
	const [query, setQuery] = useState('');
	const matches = SETTINGS_SECTIONS.filter((id) => {
		const [group, , keywords] = navigation[id];
		const text = [groups[group], SECTION_LABELS[id], keywords].join(' ').toLowerCase();
		return query
			.trim()
			.toLowerCase()
			.split(/\s+/)
			.every((word) => text.includes(word));
	});
	function navigate(id: SettingsSection) {
		setQuery('');
		onSection(id);
	}
	const dirty = dirtySections(saved, draft);
	dirtyRef.current = dirty.length > 0;

	// A path already known to be bad blocks Save with the reason beside it: the
	// point of validating before you depend on something is not writing it. A
	// path nobody has blurred yet is *unknown* rather than bad, so Save checks it
	// itself below instead of greying out over something you cannot see.
	const knownBad = AGENTS.some(({ id }) => {
		const probe = probes[id];
		return probe && !probe.status.installed && probe.path === binaryOverride(draft[BINARY_KEY[id]]);
	});
	const thresholdProblem = thresholdError(draft.usageWarnPercent, draft.usageCriticalPercent);
	const canSave = dirty.length > 0 && !knownBad && !saving && thresholdProblem === null;

	function set<K extends keyof SettingsValues>(key: K, value: SettingsValues[K]) {
		setFailure(null);
		setJustSaved(false);
		setDraft((prev) => ({ ...prev, [key]: value }));
	}

	async function save() {
		setSaving(true);
		setFailure(null);
		try {
			const paths: Partial<Record<AgentId, string | null>> = {};
			for (const { id, name } of AGENTS) {
				const path = binaryOverride(draft[BINARY_KEY[id]]);
				paths[id] = path;
				// Validate a path that has never been blurred — clicking Save straight
				// after typing must not write a path we have not checked.
				if (path && path !== binaryOverride(saved[BINARY_KEY[id]])) {
					const probe = probes[id];
					const status =
						probe?.path === path ? probe.status : await cmd.validateAgentBinary(id, path);
					setProbes((prev) => ({ ...prev, [id]: { path, status } }));
					if (!status.installed) {
						setFailure(`Nothing runnable at that path for ${name}.`);
						return;
					}
				}
			}
			// **SQLite first.** The fallible store gates the infallible one, so a
			// failed write is a clean no-op with the draft still on screen and the
			// reason attached — rather than a half-apply where the renderer's
			// preferences took and the Rust-readable one didn't, with no way to tell
			// which (F11).
			for (const { id, setting } of AGENTS) {
				const path = paths[id] ?? null;
				if (path !== binaryOverride(saved[BINARY_KEY[id]])) {
					await cmd.setSetting(setting, path);
					// What the binary resolves to now depends on it.
					await queryClient.invalidateQueries({ queryKey: queryKeys.agentCli(id) });
				}
			}
			// Read by the core's suspend sweep every tick, so it needs no restart.
			const suspend = SUSPEND_MINUTES(draft.sessionSuspendMinutes);
			if (suspend !== SUSPEND_MINUTES(saved.sessionSuspendMinutes)) {
				await cmd.setSetting('sessionSuspendMinutes', suspend);
			}
			// Read at the next close.
			if (draft.quitSessions !== saved.quitSessions) {
				await cmd.setSetting('quitSessions', quitSessionsSetting(draft.quitSessions));
			}
			// The channel the updater polls (ADR-0064). Checked straight away once
			// saved, so switching to alpha finds the newest alpha now rather than
			// in up to six hours — and the dev build's updater, which never runs,
			// stays off here too.
			const channelChanged = draft.updateChannel !== saved.updateChannel;
			if (channelChanged) {
				await cmd.setSetting('updateChannel', channelSetting(draft.updateChannel));
				// About reads the channel under its own key.
				queryClient.setQueryData(queryKeys.setting('updateChannel'), draft.updateChannel);
			}
			// F32: Rust reads it at send time, so nothing else needs telling.
			if (draft.desktopNotifications !== saved.desktopNotifications) {
				await cmd.setSetting(
					'desktopNotifications',
					desktopNotificationsSetting(draft.desktopNotifications),
				);
			}
			if (draft.confirmAgentDelegations !== saved.confirmAgentDelegations) {
				await cmd.setSetting(
					'confirmAgentDelegations',
					draft.confirmAgentDelegations ? null : 'off',
				);
			}
			// The usage monitor's switches. Rust reads them when it next polls or
			// starts a session, so a status line change reaches new sessions only.
			if (draft.usageClaudeEndpoint !== saved.usageClaudeEndpoint) {
				await cmd.setSetting(
					'usageClaudeEndpoint',
					usageEndpointSetting(draft.usageClaudeEndpoint),
				);
			}
			if (draft.usageTaskbarWidget !== saved.usageTaskbarWidget) {
				await cmd.setSetting('usageTaskbarWidget', usageOffSetting(draft.usageTaskbarWidget));
			}
			if (draft.usageStatusLine !== saved.usageStatusLine) {
				await cmd.setSetting('usageStatusLine', usageOffSetting(draft.usageStatusLine));
			}
			// The colour thresholds are read by the taskbar widget in Rust, which
			// takes them from the rows as they are written; the status bar takes
			// them from the store, so it recolours without a reload.
			const warn = thresholdSetting(draft.usageWarnPercent);
			const critical = thresholdSetting(draft.usageCriticalPercent);
			if (warn !== thresholdSetting(saved.usageWarnPercent)) {
				await cmd.setSetting('usageWarnPercent', warn);
			}
			if (critical !== thresholdSetting(saved.usageCriticalPercent)) {
				await cmd.setSetting('usageCriticalPercent', critical);
			}
			useUsageStore.getState().setThresholds(parseThresholds(warn, critical));
			if (!sameWidget(draft.taskbarWidget, saved.taskbarWidget)) {
				// The widget may have been dragged while this was open: keep where it
				// is now, unless the position and size were reset here.
				const { gap, width } = draft.taskbarWidget;
				const untouched = gap === saved.taskbarWidget.gap && width === saved.taskbarWidget.width;
				const now = untouched ? await cmd.getTaskbarWidgetConfig() : draft.taskbarWidget;
				await cmd.setTaskbarWidgetConfig({
					...draft.taskbarWidget,
					gap: now.gap,
					width: now.width,
				});
			}
			queryClient.setQueryData(queryKeys.setting('claudeBinaryPath'), {
				claudeBinary: paths.claude ?? '',
				codexBinary: paths.codex ?? '',
				opencodeBinary: paths.opencode ?? '',
				sessionSuspendMinutes: suspend ?? '',
				quitSessions: draft.quitSessions,
				updateChannel: draft.updateChannel,
				desktopNotifications: draft.desktopNotifications,
				confirmAgentDelegations: draft.confirmAgentDelegations,
				usageClaudeEndpoint: draft.usageClaudeEndpoint,
				usageTaskbarWidget: draft.usageTaskbarWidget,
				usageStatusLine: draft.usageStatusLine,
				usageWarnPercent: draft.usageWarnPercent,
				usageCriticalPercent: draft.usageCriticalPercent,
				taskbarWidget: draft.taskbarWidget,
			});
			applyPrefs(prefsOf(draft));
			if (channelChanged && !import.meta.env.DEV) checkNow();
			setSaved(draft);
			setJustSaved(true);
		} catch (e) {
			setFailure(formatError(e));
		} finally {
			setSaving(false);
		}
	}

	return (
		<div
			className="flex min-h-0 flex-1"
			onKeyDown={(event) => {
				if (
					event.key !== '/' ||
					event.defaultPrevented ||
					event.ctrlKey ||
					event.metaKey ||
					event.altKey ||
					useRecordingStore.getState().active ||
					(event.target instanceof HTMLElement &&
						event.target.closest('input,textarea,select,[contenteditable=true],[role=combobox]'))
				)
					return;
				event.preventDefault();
				search.current?.focus();
			}}
		>
			<nav
				aria-label="Settings sections"
				className="settings-rail flex min-h-0 shrink-0 flex-col px-3 pt-5"
			>
				<div className="px-3 text-lg font-semibold">Settings</div>
				<div className="relative mx-1 mt-3 mb-1">
					<Search className="pointer-events-none absolute top-3 left-3 size-4 text-muted-foreground" />
					<Input
						ref={search}
						type="search"
						className="h-10 pl-9 pr-7"
						placeholder="Search settings"
						aria-label="Search settings"
						aria-keyshortcuts="/"
						value={query}
						onChange={(event) => setQuery(event.target.value)}
						onKeyDown={(event) => {
							if (event.key === 'Enter' && !event.nativeEvent.isComposing && matches[0])
								navigate(matches[0]);
						}}
					/>
					{!query && (
						<kbd className="pointer-events-none absolute right-2 top-2 rounded border border-border px-1.5 text-sm text-muted-foreground">
							/
						</kbd>
					)}
				</div>
				<div className="min-h-0 overflow-y-auto pb-3">
					{!matches.length && (
						<p role="status" className="p-3 text-sm">
							No matching settings
						</p>
					)}
					{groups.map((group, index) => {
						const items = matches.filter((id) => navigation[id][0] === index);
						return (
							items.length > 0 && (
								<div key={group} className="flex flex-col gap-1">
									<h3 className="px-3 pt-3 text-[10px] leading-3 font-semibold uppercase tracking-widest opacity-75">
										{group}
									</h3>
									{items.map((id) => {
										const Icon = navigation[id][1];
										return (
											<Button
												key={id}
												type="button"
												variant={id === section ? 'default' : 'ghost'}
												aria-current={id === section ? 'page' : undefined}
												data-testid={`settings-nav-${id}`}
												className="flex h-[30px] w-full justify-start gap-3 px-3 font-normal aria-current:font-semibold [&:not([aria-current]):hover]:bg-primary/10 [&:not([aria-current]):hover]:text-inherit"
												onClick={() => navigate(id)}
											>
												<Icon />
												<span className="min-w-0 flex-1 truncate text-left">
													{SECTION_LABELS[id]}
												</span>
												{dirty.includes(id) && (
													<span
														data-testid={`settings-dirty-${id}`}
														aria-label="unsaved changes"
														className={`size-1.5 shrink-0 rounded-full ${id === section ? 'bg-current' : 'bg-primary'}`}
													/>
												)}
											</Button>
										);
									})}
								</div>
							)
						);
					})}
				</div>
			</nav>
			<div className="flex min-w-0 flex-1 flex-col">
				<header className="flex shrink-0 items-center justify-between px-6 py-4">
					<h2 className="text-xl font-semibold tracking-tight">{SECTION_LABELS[section]}</h2>
					<IconButton size="md" aria-label="Close settings" title="Close" onClick={onClose}>
						<X />
					</IconButton>
				</header>
				<div key={section} className="min-h-0 flex-1 overflow-y-auto px-6 pb-3">
					{section === 'agents' && (
						<>
							<ChatDefaults draft={draft} set={set} />
							<AgentsSection
								values={{
									claude: draft.claudeBinary,
									codex: draft.codexBinary,
									opencode: draft.opencodeBinary,
								}}
								onChange={(agent, next) => set(BINARY_KEY[agent], next)}
								probes={probes}
								onProbed={(agent, probe) => setProbes((prev) => ({ ...prev, [agent]: probe }))}
							/>
						</>
					)}

					{/* No draft, no Save: this section writes as you click, which is why
					    it takes nothing from `draft` and gives nothing back (F25). */}
					{section === 'profiles' && <ProfilesSection />}
					{section === 'tools' && <ToolsSection />}

					{/* The other section with no draft — this one writes nothing at all
					    (F29). */}
					{section === 'about' && <AboutSection onAdvanced={() => navigate('advanced')} />}

					{/* A switch that writes as you click, for the reason the section
						    gives (F33): turning it off cancels runs, and a draft cannot
						    be cancelled out of. */}
					{section === 'intelligence' && <IntelligenceSection />}

					{section === 'editor' && (
						<EditorChoices
							inline={draft.diffInline}
							expanded={draft.frontmatterOpen}
							onInline={(v) => set('diffInline', v)}
							onExpanded={(v) => set('frontmatterOpen', v)}
						/>
					)}

					{section === 'confirmations' && (
						<div className="divide-y divide-border">
							<h3 className="settings-caption">Closing sessions</h3>
							<SettingRow
								label="Ask before closing a running session"
								htmlFor="settings-confirm-close"
								description="Only while its agent is working — closing an idle session never asks."
							>
								<Switch
									id="settings-confirm-close"
									data-testid="settings-confirm-close"
									checked={draft.confirmCloseSession}
									onCheckedChange={(v) => set('confirmCloseSession', v)}
								/>
							</SettingRow>
							<SettingRow
								label="Ask when a middle-click closes a tab"
								htmlFor="settings-confirm-middle-click"
								description="Protect against accidental clicks on the mouse wheel."
							>
								<Switch
									id="settings-confirm-middle-click"
									data-testid="settings-confirm-middle-click"
									checked={draft.confirmCloseMiddleClick}
									onCheckedChange={(v) => set('confirmCloseMiddleClick', v)}
								/>
							</SettingRow>
							<div className="settings-note my-3">
								<h3 className="text-sm font-medium">Example prompt</h3>
								<p className="text-xs text-muted-foreground">
									A session is still working. Close it and stop the agent?
								</p>
							</div>
							<h3 className="settings-caption">Delegation</h3>
							<SettingRow
								label="Ask before starting a delegated session"
								htmlFor="settings-confirm-delegation"
								description="Turn off to let orchestrators start subagents in the background across all projects."
							>
								<Switch
									id="settings-confirm-delegation"
									checked={draft.confirmAgentDelegations}
									onCheckedChange={(v) => set('confirmAgentDelegations', v)}
								/>
							</SettingRow>
							<SettingRow
								label="Closing the application"
								description={
									<span data-testid="settings-quit-note">
										By default, quitting asks first whenever an agent session is open.
									</span>
								}
							>
								<Button variant="outline" size="sm" onClick={() => navigate('sessions')}>
									Sessions &rarr;
								</Button>
							</SettingRow>
						</div>
					)}

					{section === 'appearance' && (
						<div className="divide-y divide-border">
							<fieldset className="min-w-0 pb-5">
								<legend className="text-sm font-medium">Theme</legend>
								<p className="text-xs text-muted-foreground">
									System follows the current OS theme.
								</p>
								<div className="mt-3 grid grid-cols-3 gap-3">
									{THEME_PREFS.map(({ id, label }) => (
										<Button
											key={id}
											variant="outline"
											type="button"
											aria-pressed={draft.theme === id}
											data-testid={`settings-theme-${id}`}
											className="h-auto min-w-0 flex-col items-stretch p-1.5 aria-pressed:border-primary aria-pressed:text-primary aria-pressed:ring-1 aria-pressed:ring-primary"
											onClick={() => set('theme', id)}
										>
											<span aria-hidden="true" className="theme-sample" data-preview={id}>
												<span />
											</span>
											<span className="flex items-center justify-between px-1 capitalize">
												{label}
												{draft.theme === id && <Check />}
											</span>
										</Button>
									))}
								</div>
							</fieldset>
							<div className="pt-4">
								<SettingChoices
									title="Animations"
									hint="Progress indicators stay visible in every mode."
									testId="settings-motion"
									value={draft.motion}
									onChange={(v) => set('motion', v)}
									options={MOTION_PREFS.map((o) => ({
										...o,
										description: {
											system: 'Follow device settings',
											on: 'Animate transitions',
											off: 'Skip transitions',
										}[o.id],
									}))}
								/>
								<SettingChoices
									title="Time format"
									testId="settings-clock24"
									value={draft.clock24}
									onChange={(v) => set('clock24', v)}
									options={[
										{ id: true, label: '24-hour', preview: '14:30' },
										{ id: false, label: '12-hour', preview: '2:30 PM' },
									]}
								/>
							</div>
						</div>
					)}

					{section === 'terminal' && (
						<div className="divide-y divide-border">
							<TerminalPreview
								cursor={draft.terminalCursor}
								font={draft.terminalFont}
								size={draft.terminalFontSize}
								lineHeight={draft.terminalLineHeight}
							/>
							<SettingRow
								label="Font"
								htmlFor="settings-terminal-font"
								description="Applies to every terminal, the agent's and the footer shells. A font that is not installed falls back to the bundled one."
							>
								<Select
									value={draft.terminalFont}
									onValueChange={(v) => set('terminalFont', v as TerminalFontId)}
								>
									<SelectTrigger
										id="settings-terminal-font"
										data-testid="settings-terminal-font"
										className="w-52"
									>
										<SelectValue />
									</SelectTrigger>
									<SelectContent>
										{TERMINAL_FONTS.map(({ id, label }) => (
											<SelectItem key={id} value={id} data-testid={`settings-terminal-font-${id}`}>
												{label}
											</SelectItem>
										))}
									</SelectContent>
								</Select>
							</SettingRow>
							<SettingRow
								label="Size"
								htmlFor="settings-terminal-size"
								description="In pixels. Open terminals refit to the new size when you save."
							>
								<StepControls
									label="font size"
									values={FONT_SIZES}
									value={draft.terminalFontSize}
									onChange={(v) => set('terminalFontSize', v)}
								>
									{' '}
									<Select
										value={String(draft.terminalFontSize)}
										onValueChange={(v) => set('terminalFontSize', Number(v))}
									>
										<SelectTrigger
											id="settings-terminal-size"
											data-testid="settings-terminal-size"
											className="w-24"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{FONT_SIZES.map((size) => (
												<SelectItem
													key={size}
													value={String(size)}
													data-testid={`settings-terminal-size-${size}`}
												>
													{size}px
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</StepControls>
							</SettingRow>
							<SettingRow
								label="Line height"
								htmlFor="settings-terminal-line-height"
								description="Above 1.00 the lines of the agent's input box show gaps between rows, which is why 1.00 is the default. The preview above shows it."
							>
								<StepControls
									label="line height"
									values={LINE_HEIGHTS}
									value={draft.terminalLineHeight}
									onChange={(v) => set('terminalLineHeight', v)}
								>
									<Select
										value={draft.terminalLineHeight.toFixed(2)}
										onValueChange={(v) => set('terminalLineHeight', Number(v))}
									>
										<SelectTrigger
											id="settings-terminal-line-height"
											data-testid="settings-terminal-line-height"
											className="w-24"
										>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											{LINE_HEIGHTS.map((lh) => (
												<SelectItem
													key={lh}
													value={lh.toFixed(2)}
													data-testid={`settings-terminal-line-height-${lh.toFixed(2)}`}
												>
													{lh.toFixed(2)}
												</SelectItem>
											))}
										</SelectContent>
									</Select>
								</StepControls>
							</SettingRow>
							<div className="pt-4">
								<SettingChoices
									title="Cursor"
									testId="settings-terminal-cursor"
									value={draft.terminalCursor}
									onChange={(v) => set('terminalCursor', v)}
									options={TERMINAL_CURSORS.map((id) => ({
										id,
										label: id[0].toUpperCase() + id.slice(1),
										preview: (
											<span>
												$ git <span data-cursor={id} className="settings-cursor" />
											</span>
										),
									}))}
								/>
							</div>
						</div>
					)}

					{section === 'keyboard' && (
						<KeyboardSection
							value={draft.keymapOverrides}
							onChange={(next) => set('keymapOverrides', next)}
						/>
					)}

					{section === 'pulls' && (
						<div className="flex flex-col gap-1.5">
							<SettingChoices
								title="Review instructions"
								hint="Choose what the agent checks and how it reports findings."
								testId="review-mode"
								value={customReview}
								onChange={(custom) => {
									if (custom === customReview) return;
									if (!custom) setReviewBackup(draft.prReviewInstructions);
									setCustomReview(custom);
									set('prReviewInstructions', custom ? reviewBackup : '');
								}}
								options={[
									{ id: false, label: 'Default', description: 'Use built-in instructions.' },
									{ id: true, label: 'Custom', description: 'Write your own review criteria.' },
								]}
							/>
							<Label htmlFor="settings-pr-review-instructions">
								{customReview ? 'Custom instructions' : 'Default instructions'}
							</Label>
							<Textarea
								id="settings-pr-review-instructions"
								data-testid="settings-pr-review-instructions"
								rows={6}
								readOnly={!customReview}
								value={customReview ? draft.prReviewInstructions : DEFAULT_PR_REVIEW_INSTRUCTIONS}
								placeholder="Leave empty to use the default."
								onChange={(e) => set('prReviewInstructions', e.target.value)}
							/>
							<SettingRow
								label="Sent as one line"
								description="Line breaks, double quotes and percent signs are removed."
							>
								<Button
									variant="outline"
									size="sm"
									data-testid="settings-pr-review-reset"
									disabled={!customReview}
									onClick={() => {
										setReviewBackup('');
										setCustomReview(false);
										set('prReviewInstructions', '');
									}}
								>
									Reset to default
								</Button>
							</SettingRow>
							<div className="settings-note">
								<h3 className="text-sm font-medium">Always included</h3>
								<p className="text-xs text-muted-foreground">
									Locus supplies the pull request context and instructions to avoid writing to
									GitHub.
								</p>
							</div>
						</div>
					)}

					{section === 'advanced' && (
						<div>
							<SettingChoices
								title="Update channel"
								hint="Choose which releases Locus offers you."
								testId="settings-update-channel"
								value={draft.updateChannel}
								onChange={(v) => set('updateChannel', v)}
								options={CHANNELS.map((o) => ({
									...o,
									preview:
										o.id === 'stable' ? (
											<ShieldCheck className="size-8!" />
										) : (
											<FlaskConical className="size-8!" />
										),
									description:
										o.id === 'stable'
											? 'Releases selected for everyday use.'
											: 'Early builds with experimental changes.',
								}))}
							/>
							<div className="settings-note">
								<h3 className="text-sm font-medium">Switching back to Stable</h3>
								<p className="text-xs text-muted-foreground">
									Your installed version stays in place until the next eligible stable release.
									Locus never downgrades automatically.
								</p>
							</div>
							<SettingRow label="Installed version" description="View build and release details.">
								<Button variant="outline" size="sm" onClick={() => navigate('about')}>
									About &rarr;
								</Button>
							</SettingRow>
						</div>
					)}

					{section === 'sessions' && (
						<div className="divide-y divide-border">
							<SettingChoices
								title="When quitting with open sessions"
								value={draft.quitSessions}
								onChange={(v) => set('quitSessions', v)}
								testId="settings-quit-sessions"
								options={QUIT_CHOICES.filter(({ id }) => id !== 'keep' || isWindows()).map((o) => ({
									...o,
									description: {
										ask: 'Decide each time.',
										keep: 'Keep sessions running in the background.',
										stop: 'End every session on quit.',
									}[o.id],
								}))}
							/>
							<h3 className="settings-caption">Startup and alerts</h3>
							<SettingRow
								label="Restore open tabs on launch"
								htmlFor="settings-restore-tabs"
								description="Reopens the session tabs you had. They come back stopped: nothing starts until you open one."
							>
								<Switch
									id="settings-restore-tabs"
									data-testid="settings-restore-tabs"
									checked={draft.restoreTabs}
									onCheckedChange={(v) => set('restoreTabs', v)}
								/>
							</SettingRow>
							<SettingRow
								label="Desktop notifications"
								htmlFor="settings-desktop-notifications"
								description="When a session wants you and the window is in the background. They also depend on your system's notification settings."
							>
								<Switch
									id="settings-desktop-notifications"
									data-testid="settings-desktop-notifications"
									checked={draft.desktopNotifications}
									onCheckedChange={(v) => set('desktopNotifications', v)}
								/>
							</SettingRow>
							{/* The suspend tick runs only on Windows. */}
							{isWindows() && <h3 className="settings-caption">Inactivity</h3>}
							{isWindows() && (
								<SettingRow
									label="Suspend idle sessions after (minutes)"
									htmlFor="settings-session-suspend"
									description="A session that has finished is closed and restarts when you return to its tab. Sessions waiting for your answer stay running. 0 = never."
								>
									<div className="flex items-center gap-1">
										<IconButton
											aria-label="Decrease idle minutes"
											disabled={suspension <= 0}
											onClick={() => set('sessionSuspendMinutes', String(suspension - 1))}
										>
											<Minus />
										</IconButton>
										<Input
											id="settings-session-suspend"
											data-testid="settings-session-suspend"
											className="w-16"
											type="number"
											min={0}
											max={1440}
											placeholder="15"
											value={draft.sessionSuspendMinutes}
											onChange={(e) => set('sessionSuspendMinutes', e.target.value)}
										/>
										<IconButton
											aria-label="Increase idle minutes"
											disabled={suspension >= 1440}
											onClick={() => set('sessionSuspendMinutes', String(suspension + 1))}
										>
											<Plus />
										</IconButton>
									</div>
								</SettingRow>
							)}
							{isWindows() && (
								<p className="settings-note text-sm">
									{suspension === 0
										? 'Finished sessions stay open.'
										: `A session that finishes at ${exampleStart} closes at ${
												suspendTime
											}. Return to its tab to restart it.`}
								</p>
							)}
						</div>
					)}

					{section === 'usage' && (
						<div className="divide-y divide-border">
							<SettingRow
								label="Show the status bar"
								htmlFor="settings-show-status-bar"
								description="Plan limits for each agent and the session in front, along the bottom of the window."
							>
								<Switch
									id="settings-show-status-bar"
									data-testid="settings-show-status-bar"
									checked={draft.showStatusBar}
									onCheckedChange={(v) => set('showStatusBar', v)}
								/>
							</SettingRow>
							{!thresholdProblem && (
								<div className="settings-note my-3">
									<h3 className="settings-caption">Threshold preview</h3>
									<div className="my-3 flex h-2.5 overflow-hidden rounded-full bg-red-500">
										<span className="bg-emerald-600" style={{ width: `${thresholds.warn}%` }} />
										<span
											className="bg-amber-500"
											style={{ width: `${thresholds.critical - thresholds.warn}%` }}
										/>
									</div>
									<div className="flex justify-between text-xs">
										<span>Warning at {thresholds.warn}%</span>
										<span>Critical at {thresholds.critical}%</span>
									</div>
								</div>
							)}
							{(['warn', 'critical'] as const).map((kind) => {
								const warning = kind === 'warn';
								const key = warning ? 'usageWarnPercent' : 'usageCriticalPercent';
								return (
									<SettingRow
										key={kind}
										label={warning ? 'Warning' : 'Critical'}
										htmlFor={key}
										description={
											warning
												? 'Switch to amber at this level. Leave blank for 70%.'
												: 'Switch to red at this level. Leave blank for 90%.'
										}
									>
										<div className="flex items-center gap-2">
											<Input
												id={key}
												aria-label={warning ? 'Warning threshold' : 'Critical threshold'}
												data-testid={warning ? 'settings-usage-warn' : 'settings-usage-critical'}
												className="w-16"
												type="number"
												min={1}
												max={100}
												placeholder={warning ? '70' : '90'}
												value={draft[key]}
												onChange={(e) => set(key, e.target.value)}
											/>
											<span className="text-muted-foreground text-xs">%</span>
										</div>
									</SettingRow>
								);
							})}
							{thresholdProblem && (
								<p
									data-testid="settings-usage-thresholds-error"
									className="py-2 text-destructive text-xs"
								>
									{thresholdProblem}
								</p>
							)}
							<h3 className="settings-caption">Data sources</h3>
							<OpenCodeGoKey />
							<SettingRow
								label="Forward Claude limits through the status line"
								htmlFor="settings-usage-status-line"
								description="Locus adds a status line to the Claude sessions it starts, to read your plan limits from it. Your own status line keeps working. If you have none, Claude Code hides some footer hints (like esc to interrupt) while a status line is set — turn this off to get them back. Unified Chat also reads limits directly when Claude Code reports them. Takes effect for sessions started after the change."
							>
								<Switch
									id="settings-usage-status-line"
									data-testid="settings-usage-status-line"
									checked={draft.usageStatusLine}
									onCheckedChange={(v) => set('usageStatusLine', v)}
								/>
							</SettingRow>
							{isWindows() && (
								<SettingRow
									label="Show usage in the Windows taskbar"
									htmlFor="settings-usage-taskbar"
									description="A small readout beside the system tray while Locus is running."
								>
									<Switch
										id="settings-usage-taskbar"
										data-testid="settings-usage-taskbar"
										checked={draft.usageTaskbarWidget}
										onCheckedChange={(v) => set('usageTaskbarWidget', v)}
									/>
								</SettingRow>
							)}
							{isWindows() && draft.usageTaskbarWidget && (
								<TaskbarWidgetSettings
									value={draft.taskbarWidget}
									onChange={(v) => set('taskbarWidget', v)}
								/>
							)}

							<SettingRow
								label="Read Claude limits from Anthropic's usage endpoint"
								htmlFor="settings-usage-endpoint"
								description="Polls an undocumented Anthropic endpoint with the login Claude Code saved on this computer, for fresher limits and per-model figures. Anthropic's terms restrict third-party use of Claude.ai credentials; turn this on only if you accept that. Locus only reads the login, never changes or sends it anywhere else."
							>
								<Switch
									id="settings-usage-endpoint"
									data-testid="settings-usage-endpoint"
									checked={draft.usageClaudeEndpoint}
									onCheckedChange={(v) => set('usageClaudeEndpoint', v)}
								/>
							</SettingRow>
						</div>
					)}
				</div>
				<footer className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-4 py-2.5">
					{!failure && dirty.length > 0 && (
						<p className="mr-auto truncate text-xs text-primary">
							Unsaved changes in {dirty.map((id) => SECTION_LABELS[id]).join(', ')}
						</p>
					)}{' '}
					{failure && (
						<p data-testid="settings-error" className="mr-auto text-destructive text-xs">
							{failure}
						</p>
					)}
					<Button variant="outline" size="sm" onClick={onClose}>
						Cancel
					</Button>
					{/* Save is the unsaved-changes indicator: disabled until something
				    differs from what is stored. */}
					<Button
						size="sm"
						className="min-w-20"
						aria-live="polite"
						data-testid="settings-save"
						disabled={!canSave}
						onClick={() => void save()}
					>
						{saving ? (
							'Saving…'
						) : justSaved && !dirty.length ? (
							<>
								<Check aria-hidden="true" />
								Saved
							</>
						) : (
							'Save'
						)}
					</Button>
				</footer>
			</div>
		</div>
	);
}

/** The channel picker's options, stable first because it is the default. */
const CHANNELS: readonly { id: UpdateChannel; label: string }[] = [
	{ id: 'stable', label: 'Stable' },
	{ id: 'alpha', label: 'Alpha' },
];

const QUIT_CHOICES: readonly { id: QuitSessions; label: string }[] = [
	{ id: 'ask', label: 'Ask' },
	{ id: 'keep', label: 'Leave them running' },
	{ id: 'stop', label: 'Stop all' },
];

/** The sizes and line heights the two selects offer, from the ranges
 *  `terminalOptions` clamps to. */
const FONT_SIZES = Array.from(
	{ length: (FONT_SIZE_RANGE.max - FONT_SIZE_RANGE.min) / FONT_SIZE_RANGE.step + 1 },
	(_, i) => FONT_SIZE_RANGE.min + i * FONT_SIZE_RANGE.step,
);
const LINE_HEIGHTS = Array.from(
	{
		length:
			Math.round((LINE_HEIGHT_RANGE.max - LINE_HEIGHT_RANGE.min) / LINE_HEIGHT_RANGE.step) + 1,
	},
	(_, i) => Number((LINE_HEIGHT_RANGE.min + i * LINE_HEIGHT_RANGE.step).toFixed(2)),
);

/**
 * The terminal settings' preview: the draft's font, size and line height on the
 * Terminal Well, so a choice is seen before Save rather than after.
 *
 * Plain CSS, not an xterm: the preview exists to show the three things CSS
 * controls, and an xterm per settings open would be a terminal that is never
 * written to. The box is there because that is where a line height above 1.0
 * shows first — a gap in the vertical strokes (ADR-0082).
 */
function TerminalPreview({
	cursor,
	font,
	size,
	lineHeight,
}: {
	cursor: TerminalCursor;
	font: TerminalFontId;
	size: number;
	lineHeight: number;
}) {
	const {
		fontFamily,
		fontSize,
		lineHeight: lh,
	} = terminalOptions({
		terminalFont: font,
		terminalFontSize: size,
		terminalLineHeight: lineHeight,
		terminalCursor: cursor,
	});
	return (
		<div className="py-3">
			<div
				data-testid="settings-terminal-preview"
				aria-hidden="true"
				className="overflow-x-auto rounded-xl bg-[#1b2233] px-4 py-4 text-[#e3e9f9] whitespace-pre"
				style={{ fontFamily, fontSize, lineHeight: lh }}
			>
				<span className="text-[#97b7ff]">~/workspace </span>git status --short{'\n'}
				<span className="text-[#eac18e]"> M </span>src/App.tsx{'\n'}
				{'╭───────────────╮\n│ > hello'}
				<span data-cursor={cursor} className="settings-cursor" />
				{'      │\n╰───────────────╯'}
			</div>
		</div>
	);
}

/** The draft minus the values that aren't renderer preferences — the ones
 *  that live in SQLite because Rust reads them. */
function prefsOf(values: SettingsValues): Prefs {
	const {
		claudeBinary: _binary,
		codexBinary: _codex,
		opencodeBinary: _opencode,
		sessionSuspendMinutes: _suspend,
		quitSessions: _quitSessions,
		updateChannel: _channel,
		desktopNotifications: _notifications,
		confirmAgentDelegations: _confirmDelegations,
		usageClaudeEndpoint: _usageEndpoint,
		usageTaskbarWidget: _usageTaskbar,
		usageStatusLine: _usageStatusLine,
		usageWarnPercent: _usageWarn,
		usageCriticalPercent: _usageCritical,
		taskbarWidget: _taskbarWidget,
		...prefs
	} = values;
	// Empty means the shipped default (F31); stored trimmed so it stays empty.
	return { ...prefs, prReviewInstructions: prefs.prReviewInstructions.trim() };
}
