// ── Core domain models ───────────────────────────────────────────────────────

/**
 * A folder in the workspace (F1, ADR-0011).
 *
 * `realPath` is not optional: a project *is* a folder, so it always has one.
 * That was not true of the old model, where a project was a directory in
 * Claude's store whose folder we might never have identified.
 */
export interface Project {
	/** uuid v4. Not derived from the path — moving a folder later can keep the
	 *  project rather than orphaning its place in the sidebar and its sessions. */
	id: string;
	realPath: string;
	displayName: string;
	lastSessionAt: number | null;
	sessionCount: number;
	/** The folder is gone from disk. Set by the indexer's scan, not computed per
	 *  `list_projects` call — that query is polled every 2s. */
	missing: boolean;
	/** The folder is on the Windows drive, seen from inside WSL (ADR-0044).
	 *
	 *  Computed per query rather than stored — it is a prefix test on the path,
	 *  with nothing to go stale. Always false on macOS, on Linux, and on Windows
	 *  for a project kept inside the distribution, which is where projects
	 *  belong: over the 9p share inotify delivers nothing, so the session list
	 *  silently stops updating, and git is slow. */
	windowsFilesystem: boolean;
	/** Which Claude profile this project's **new** sessions run as (F25 slice 3).
	 *  Null means the agent's default — which is what no assignment means, so an
	 *  install that never assigned anything has null everywhere.
	 *
	 *  On the project rather than fetched separately because the right-click menu
	 *  that changes it is drawn from this list, which the sidebar already polls. */
	profileId: string | null;
	/** That profile's name, for the menu. Null alongside a null `profileId`. */
	profileName: string | null;
}

/**
 * One row of the sidebar's tree (F1, ADR-0025).
 *
 * **The order is the array's order**, and a group's contents are the array order
 * of `children` — neither carries its ordinal across the boundary.
 * `sidebar_rows.sort_order` is sparse by design (a new row gets
 * `MIN(sort_order) - 1` so it lands on top without renumbering), so an ordinal
 * the renderer could see would be a number it must not do arithmetic with. What
 * goes back is `SidebarOrder` — ids in order — and `reorder_sidebar` assigns the
 * numbers.
 *
 * A discriminated union on `kind`, matching Rust's
 * `#[serde(tag = "kind", rename_all = "camelCase")]`.
 */
export type SidebarRow =
	| {
			kind: 'project';
			/** The **row's** id, not the project's. Durable, and what
			 *  `reorderSidebar` addresses. A project has exactly one row. */
			rowId: string;
			project: Project;
	  }
	| {
			kind: 'group';
			rowId: string;
			name: string;
			/** Possibly empty — a group you made and have not filled yet is a
			 *  container you made on purpose (F1). */
			children: SidebarChild[];
	  };

/**
 * A project inside a group.
 *
 * Its own type rather than a reused `SidebarRow` because a group cannot contain a
 * group: the schema's `CHECK (kind = 'project' OR parent_id IS NULL)` says so,
 * and this makes the same statement in the type the renderer reads.
 */
export interface SidebarChild {
	rowId: string;
	project: Project;
}

/**
 * The order the renderer is asking for — what `reorderSidebar` sends back.
 *
 * Deliberately not `SidebarRow`: this carries ids and nothing else. Sending the
 * rendered shape would mean sending names and project payloads to a command
 * whose only job is ordering, and then deciding whether to trust them.
 */
export type SidebarOrder =
	| { kind: 'project'; rowId: string }
	| { kind: 'group'; rowId: string; children: string[] };

/**
 * A folder an agent has worked in that isn't in the workspace yet — one row in
 * the "Import from Claude Code" list (F1).
 *
 * Read from the agent's store directly rather than from the index, since
 * nothing outside the workspace is indexed.
 */
export interface ImportCandidate {
	/** Which agent's store this came from. `'claude'` today. */
	agent: string;
	/** The agent's own directory name — the stable key for the row. */
	key: string;
	realPath: string;
	displayName: string;
	sessionCount: number;
	lastActivityAt: number | null;
	/** The folder is gone from disk. Still importable: every transcript is still
	 *  there and only *starting* a session is impossible. */
	missing: boolean;
	/** Already in the workspace — the row renders checked and disabled rather
	 *  than being hidden. */
	alreadyOpen: boolean;
}

export interface SessionSummary {
	id: string;
	projectId: string;
	title: string;
	createdAt: number;
	updatedAt: number;
	turnCount: number;
	cwd: string | null;
	/** Set when this is a sub-agent transcript (`<session>/subagents/agent-*`):
	 *  the id of the session that spawned it. Sub-agent sessions are readable
	 *  read-only — the session view shows their transcript with no terminal,
	 *  because `claude --resume` cannot open them. */
	subagentOf: string | null;
	/** The checkout of the project's repository this session is working in, as
	 *  last signalled through the IDE bridge (F21). Null for the ordinary case —
	 *  no signal, so the checkout is derived from `cwd` instead.
	 *
	 *  **A record, not a guarantee**: the path may have been removed since, so it
	 *  is validated against `gitWorktrees` before being used. */
	worktree: string | null;
	/** The **last** `cwd` the transcript records, where `cwd` is the first (F21).
	 *
	 *  How the panel notices an agent that moved into a worktree without saying
	 *  so. Only ever read through containment against the repository's checkouts,
	 *  which is what makes the churn between the two harmless: a `cd` into
	 *  `node_modules/…` is still inside the main checkout and resolves to it. */
	lastCwd: string | null;
	/** The recent **absolute** paths this session's tools named, oldest first
	 *  (F21).
	 *
	 *  The signal for an agent that drives another checkout by absolute path and
	 *  so never moves its own cwd — the shape neither `lastCwd` nor the bridge can
	 *  see. Read through the same containment, ahead of `lastCwd`, and believed
	 *  only where it lands in a *linked* checkout: the most recent entry that does
	 *  wins and the rest are ignored, which is what lets the harvest behind it be
	 *  loose enough to read shell commands. */
	touchedPaths: string[];
	/** The routine that started this session, when one did (F22).
	 *
	 *  Outlives the routine: deleting one nulls the link rather than cascading,
	 *  so a session it started keeps its origin icon and loses only the name. */
	routineId: string | null;
	/** That routine's name, for the origin icon's tooltip. Null when the routine
	 *  has been deleted since. */
	routineName: string | null;
	/** When the routine started this session (`session_routines.created_at`).
	 *  The durable half of its label: it survives the session gaining a title of
	 *  its own, and a reload. */
	routineStartedAt: number | null;
	/** Whether you pinned this session to the top of its project's list (F2).
	 *
	 *  The row's **own** pin. A sub-agent is never pinned itself and cannot be —
	 *  it is not a session you go back into — but it does travel above unpinned
	 *  rows when the session that spawned it is pinned, because the backend orders
	 *  the group and `groupSessions` only nests. */
	pinned: boolean;
	/** The profile this session **is running or ran under** (F25 slice 3) — the
	 *  one whose store holds its transcript, which is what a resume has to use
	 *  even when the project has since been reassigned.
	 *
	 *  Null for a session the scan has not seen yet: no transcript, so nothing to
	 *  have been written anywhere, and a spawn falls through to the project's
	 *  assignment. */
	profileName: string | null;
	/** Which agent wrote this transcript — the profile's agent (F30). What
	 *  the session header's mark reads for a session that is not live. */
	agent: AgentId;
}

/** A sub-agent running now (F23): its meta file has no `finished` key. */
export interface RunningSubagent {
	id: string;
	agentType: string;
	description: string;
	/** The model that answered last; null before its first reply. */
	model: string | null;
	/** Epoch ms. */
	startedAt: number;
}

export interface SessionPage {
	id: string;
	events: SessionEvent[];
	offset: number;
	limit: number;
	total: number;
}

// The JSONL event shape we parse. See specs/02-data-model.md for the
// full schema documentation.
//
// Only `type` is guaranteed. Meta events (`mode`, `permission-mode`,
// `ai-title`, `file-history-snapshot`, …) have no `uuid` or `timestamp`.
export interface SessionEvent {
	type: string;
	uuid?: string;
	parentUuid?: string;
	timestamp?: string;
	sessionId?: string;
	cwd?: string;
	version?: string;
	message?: SessionMessage;
	// Anything else we don't model — preserved verbatim for rendering.
	[extra: string]: unknown;
}

export interface SessionMessage {
	role: 'user' | 'assistant' | string;
	content: string | ContentBlock[];
}

export type ContentBlock =
	| { type: 'text'; text: string }
	| { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
	| {
			type: 'tool_result';
			tool_use_id: string;
			content: string | ContentBlock[];
			is_error?: boolean;
	  }
	| { type: 'thinking'; thinking: string }
	| { type: string; [extra: string]: unknown };

// ── Search ──────────────────────────────────────────────────────────────────

export interface SearchHit {
	sessionId: string;
	projectId: string;
	/** Workspace project display name, JOINed for the result label. A hit that
	 *  only names its session answers "which conversation" but not "which
	 *  codebase", and the second question is the one you are usually asking. */
	projectName: string;
	/** The project's folder on disk. Carried so a hit can render the same
	 *  path-hashed `ProjectIcon` the sidebar and tab strip do — the hue comes
	 *  from the path, so a name alone would colour it differently. */
	projectPath: string;
	/** Session title (may be empty if not yet derived). */
	title: string;
	role: string;
	snippet: string;
	/** Which agent wrote the session (F30), for the mark beside the title. */
	agent: AgentId;
}

// ── Terminal ────────────────────────────────────────────────────────────────

export type TerminalId = string;

/**
 * What a session is doing, derived from Claude's own terminal title (F10,
 * ADR-0015). Mirrors `services::terminal::TerminalStatus`.
 *
 * Three values because three is what the source honestly supports. There is no
 * `idle` — nothing distinguishes "alive with nothing pending" from "stopped and
 * waiting for you" — and `running` was renamed `working` because its meaning
 * narrowed: a live PTY sitting at the prompt is `waiting_input` now.
 */
export type TerminalStatus = 'working' | 'waiting_input' | 'stopped' | 'unknown';

/**
 * Which CLI a session runs (F30, ADR-0060). The value of every `agent` column.
 * A union rather than a string for the reason `SettingKey` is one.
 */
export type AgentId = 'claude' | 'codex' | 'opencode';

/** What `terminal_spawn` hands back (F30): the PTY, and which agent Rust
 *  resolved for it — from the launch override, the profile, or `agent.default`.
 *  Returned rather than re-derived here so the header mark and the spawn can
 *  never disagree. Mirrors `commands::terminal::Spawned`. */
export interface Spawned {
	id: TerminalId;
	agent: AgentId | null;
	/** The slot the core already attached this terminal on, for this client. */
	slot: number;
}

/** `session:adopted` (F30, ADR-0062): a session that started under an id
 *  factorai minted has been named by its agent. Emitted once per PTY; the
 *  renderer re-keys the route, the tab, the pool and the store in one go.
 *  Mirrors `services::terminal::SessionAdoptedEvent`. */
export interface SessionAdoptedEvent {
	id: TerminalId;
	provisional: string;
	adopted: string;
	projectId: string;
}

/**
 * What a PTY *is*, which is not what it is doing. Mirrors
 * `services::terminal::TerminalKind`.
 *
 * `shell` is the terminal in a project's footer (F23). It carries a project id
 * and **no session id at all** (ADR-0032): it outlives every session of that
 * project, and `bySession` — keyed by session id, meaning "the agent" — would
 * otherwise have filed one over the agent it happened to be drawn under.
 */
export type TerminalKind = 'agent' | 'shell' | 'ssh';

export interface TerminalStatusDto {
	id: TerminalId;
	/** Null for a shell, which has no session (ADR-0032). */
	sessionId: string | null;
	projectId: string;
	status: TerminalStatus;
	lastActivity: number;
	kind: TerminalKind;
	/** The renderer's own pane key for a shell, handed straight back so a
	 *  reloaded renderer can re-bind this PTY to the pane it belongs to
	 *  (ADR-0032). Null for a local agent, which is found by its session id;
	 *  a host's agent tab sets its own key (ADR-0136). */
	clientKey: string | null;
	/** Where this terminal is running. A shell chip that outlives its process
	 *  respawns here (F23). */
	cwd: string;
	/** Which agent runs in it (F30); null for a shell. */
	agent: AgentId | null;
}

/**
 * What the footer needs to open a shell (F23). Mirrors
 * `services::terminal::ShellSpawnOpts`.
 *
 * Deliberately not `SpawnOpts` with a flag on it: half of that struct is about
 * a Claude session — the transcript probe, a routine's first prompt — and none
 * of it means anything here.
 */
export interface ShellSpawnOpts {
	/** This renderer's key for the pane the shell fills — a `shell:<uuid>`.
	 *  Round-tripped through Rust and never read there; it is what a reloaded
	 *  renderer matches a live PTY against (ADR-0032). */
	clientKey: string;
	/** The project this shell belongs to, and the whole of its lifetime rule.
	 *  There is no session id: nothing about a session kills a shell
	 *  (ADR-0032). */
	projectId: string;
	/** Required, unlike an agent's: the caller knows which checkout the footer
	 *  is under (F21) and there is no transcript to fall back to. */
	cwd: string;
	cols: number;
	rows: number;
}

export interface SpawnOpts {
	/** The session this PTY runs. Always set: factorai names its own sessions
	 *  (ADR-0008), so a brand-new one has an id before any process exists. The
	 *  backend decides `--resume` vs `--session-id` by probing for the
	 *  transcript — callers never say which they want. */
	sessionId: string;
	/** The workspace project this session belongs to. Used for grouping — the
	 *  status dots, the new-session reuse rule — and nothing else. It says
	 *  nothing about where the transcript lives; `cwd` does. */
	projectId: string;
	/** The project's folder. Also what the transcript path is derived from,
	 *  since that is exactly what Claude encodes to name its own directory. */
	cwd?: string;
	cols: number;
	rows: number;
	/** A first message for the agent, appended to argv (F22, ADR-0026 § 4).
	 *
	 *  Only a routine fire sets it. Argv rather than a write into the PTY: a
	 *  write races the CLI's startup and lands in a trust dialog when it loses. */
	initialPrompt?: string;
	/** The launch override (F30): the `+` menu named an agent other than the
	 *  project's. Absent for every other caller; Rust then resolves the
	 *  session's profile, the project's, `agent.default`, Claude — in that order. */
	agent?: AgentId;
	/** The caller's key for this terminal, so a host's tab finds its agent
	 *  again after a restart (ADR-0136). Absent for every local caller. */
	clientKey?: string;
}

export interface ClaudeCliStatus {
	/** The binary resolved — **not** that `claude --version` answered. A
	 *  resolved path with a null `version` is a real state (a wrapper script, a
	 *  half-finished install), and the settings page says so rather than calling
	 *  a binary that spawns sessions perfectly well "not installed". */
	installed: boolean;
	binaryPath: string | null;
	version: string | null;
}

/**
 * A setting **Rust** reads, written through `get_setting` / `set_setting`
 * (F11, ADR-0013). Mirrors the Rust enum of the same name.
 *
 * Preferences only the renderer reads are not here — they live in `prefsStore`
 * on localStorage, which is synchronous and so paints them on the first frame.
 * A union rather than a free string for the reason `GitRev` is one: a
 * misspelled key would otherwise read as "unset" with nothing to catch it.
 */
export type SettingKey =
	| 'claudeBinaryPath'
	| 'codexBinaryPath'
	| 'openCodeBinaryPath'
	| 'agentDefault'
	| 'routinesCatchupHours'
	| 'routinesMaxConcurrent'
	| 'updateChannel'
	| 'desktopNotifications'
	| 'confirmAgentDelegations'
	| 'projectIntelligence'
	| 'usageClaudeEndpoint'
	| 'usageTaskbarWidget'
	| 'usageStatusLine'
	| 'usageWarnPercent'
	| 'usageCriticalPercent'
	| 'sessionSuspendMinutes'
	| 'quitSessions';

/**
 * What quitting with live agent sessions does, stored under `quitSessions`:
 * ask is the absence of a row, and `keep` is offered on Windows only.
 */
export type QuitSessions = 'ask' | 'keep' | 'stop';

/**
 * The update channel an install follows (F14, ADR-0064). Stored under
 * `updateChannel`; unset or unknown reads as `stable`.
 */
export type UpdateChannel = 'stable' | 'alpha';

/**
 * What `check_update` found, field for field what the updater plugin's JS
 * `Update` constructor takes. `rid` is the plugin's own resource, so download
 * and install stay the plugin's commands. Mirrors Rust `UpdateMetadata`.
 */
export interface UpdateMetadata {
	rid: number;
	currentVersion: string;
	version: string;
	date?: string;
	body?: string;
	rawJson: Record<string, unknown>;
}

/** One `check_update` answer. Mirrors Rust `UpdateCheck`. */
export interface UpdateCheck {
	/** The channel that was asked. */
	channel: UpdateChannel;
	/** Null when that channel has nothing newer than this build. */
	update: UpdateMetadata | null;
}

/**
 * Emitted from `CloseRequested` when quitting needs a confirmation — which is
 * when an agent session is live and no choice was remembered (ADR-0020). A
 * window close with only shells never fires this; Rust stops them and lets the
 * close through.
 */
export interface QuitRequestedEvent {
	/** Every live PTY, i.e. what quitting terminates. */
	liveCount: number;
	/** How many of those an agent is working in; may be 0 — live agents, not
	 *  working ones, are what opens the dialog. */
	workingCount: number;
	/** Live agent sessions — what "Leave them running" keeps. At least 1. */
	agentCount: number;
	/** The counts are the last ones heard: qursor-core did not answer in time,
	 *  so `workingCount` may be 0 or out of date. The dialog says so and does
	 *  not claim how many are working. */
	stale: boolean;
	/** The dialog offers "Leave them running": on Windows, with a core that
	 *  does not share the app's job. Rust decides; the dialog follows. */
	keepSupported: boolean;
	/** The core is in a job (it could not break away from the one the app was
	 *  started in), so it may die with the app (issue #17); the dialog says why
	 *  keep is missing. */
	coreSharesAppJob: boolean;
}

// ── Files ───────────────────────────────────────────────────────────────────

/** One entry in a project directory listing (F12 file tree). */
export interface DirEntry {
	name: string;
	/** Absolute path on disk — pass it straight back to `listDir` to expand. */
	path: string;
	/** True for directories and for symlinks resolving to one. */
	isDir: boolean;
	isSymlink: boolean;
	/** Symlink resolving outside the project root (or unresolvable): shown,
	 *  never expanded. */
	symlinkOutsideRoot: boolean;
	/** Bytes for files, 0 for directories. */
	size: number;
	/** Epoch milliseconds, null when the filesystem won't say. */
	modifiedAt: number | null;
	/** Git would ignore this path — the tree dims it. Always false outside a
	 *  repository, or when it can't be opened (F12). */
	ignored: boolean;
}

export interface DirListing {
	entries: DirEntry[];
	/** Entries found before the cap — `total > entries.length` when truncated. */
	total: number;
	truncated: boolean;
}

/**
 * What a path on disk turned out to be, for the terminal's link provider (F19).
 *
 * Three states and no error case: the only question is "can I usefully open
 * this", and a broken symlink, a permission error and a path that was never
 * there all answer it the same way. Mirrors Rust's `PathKind`.
 */
export type PathKind = 'file' | 'directory' | 'missing';

/**
 * What the renderer has on screen, reported to the backend so the IDE bridge
 * can answer honestly rather than guess (F20). Mirrors Rust's `UiSnapshot`.
 *
 * Two of the bridge's answers depend on it and Rust cannot see the UI:
 * `getOpenEditors` has to name real files, and an `openFile` for a session that
 * is not in front marks its tab instead of taking the window.
 */
export interface UiSnapshot {
	/** The session whose tab is in front, or null when the human is somewhere
	 *  that isn't a session. */
	activeSession: string | null;
	/** What the viewer is showing (`?file=`), if anything. */
	openFile: string | null;
}

/**
 * The agent asked us to show a file (F20).
 *
 * `frontmost` is decided in Rust, from whether this session is the one in front
 * *and* whether the agent asked to be intrusive. The renderer obeys rather than
 * re-deciding, so the rule lives in one place.
 */
/**
 * A file, or a run of lines in one, handed to the agent as context (F20).
 *
 * **`lineStart`/`lineEnd` are 1-based and inclusive here** — the numbers the
 * human selected and the viewer showed them. The wire is 0-based; Rust's
 * `protocol::at_mentioned` is the single place that converts, and its doc
 * comment carries the evidence for why.
 */
export interface Mention {
	path: string;
	lineStart?: number;
	lineEnd?: number;
}

/**
 * Where a session's IDE bridge stands (F20).
 *
 * The header draws nothing while this is healthy — a badge for a working bridge
 * is a label that is always on, and a label that is always on is one you stop
 * reading. `error` is the only field the UI acts on; `connected` is for the log.
 */
export interface IdeStatusEvent {
	sessionId: string;
	connected: boolean;
	/** Why the bridge is unusable, in words a human can act on. Null when there
	 *  is nothing wrong to report. */
	error: string | null;
}

/** The checkout a session is working in, after a bridge signal (F21).
 *
 *  Emitted **after** the row is written, so what the renderer shows and what a
 *  reload would show cannot disagree. */
export interface SessionWorktreeEvent {
	sessionId: string;
	path: string;
	/** The checkout's own branch, for the header badge. Null on a detached
	 *  HEAD. */
	branch: string | null;
}

export interface IdeOpenFileEvent {
	sessionId: string;
	path: string;
	/** 1-based, straight into the viewer's `&line=`. */
	line: number | null;
	frontmost: boolean;
}

/**
 * A file's contents for the viewer (F7).
 *
 * No `mime`: the viewer resolves a language from the extension via Monaco's
 * own language registry (ADR-0007).
 */
export interface FileContents {
	path: string;
	/** Empty when `isBinary`, or cut at the cap when `truncated`. */
	contents: string;
	/** True size on disk, whatever was actually returned. */
	size: number;
	/** A null byte turned up in the first 8KB. */
	isBinary: boolean;
	/** Longer than the requested cap — refetch with no cap to see it all. */
	truncated: boolean;
	/** Lines in `contents` (0 for empty or binary). */
	lineCount: number;
	/** The bytes did not decode as UTF-8, so `contents` carries U+FFFD where
	 *  they were (F26). Still worth reading — a latin-1 source file is
	 *  readable — but writing this string back would destroy the original
	 *  bytes, so the viewer opens a lossy file read-only. */
	lossy: boolean;
	/** `contents` is a SOPS-encrypted file (F27), decided in Rust from the
	 *  metadata block in the bytes and never from the filename.
	 *
	 *  Ciphertext is readable and never writable — an edit invalidates the MAC
	 *  — so this is the fifth read-only reason in the viewer's footer. The way
	 *  to change one is Decrypt, edit the plaintext, encrypt on save. */
	sopsEncrypted: boolean;
}

/**
 * Whether `sops` can be driven at all, for the viewer's Decrypt control (F27).
 * Mirrors the Rust `SopsStatus`.
 *
 * Asked before the control is pressed rather than after: a disabled control
 * that names the reason is the point, and a button that fails on click is what
 * it replaces. No key material is read to answer it.
 */
export interface SopsStatus {
	/** A `sops` that ran and is new enough for the subcommands we call. The one
	 *  question the control asks. */
	usable: boolean;
	/** Where it was found, for the message when it is not usable. */
	binaryPath: string | null;
	/** `3.13.1`, from `sops --version`. Null for a binary that did not answer —
	 *  a wrapper script, a broken install — which is not the same as absent. */
	version: string | null;
	/** Found, answered, and older than the 3.9 floor. */
	tooOld: boolean;
}

/**
 * One image, ready for an `<img src>` (F7).
 *
 * Separate from `FileContents` rather than a field on it: that type is shared
 * with `git_blob` and its `contents` is text bound for Monaco. This one carries
 * a `mime` for the opposite reason `FileContents` doesn't — a data URL needs
 * the type, and it is read from the file's magic bytes rather than guessed
 * from its extension.
 */
export interface ImageContents {
	path: string;
	/** Sniffed from the bytes, e.g. `image/png`. Never the extension. */
	mime: string;
	/** Standard base64 of the whole file. */
	base64: string;
	/** Size on disk, in bytes. */
	size: number;
}

/**
 * One PDF's bytes, for pdf.js to parse in the renderer (F7).
 *
 * `ImageContents` without the `mime`: `read_pdf` refuses anything that isn't
 * `%PDF-`, so the type is a constant and sending it would be restating the
 * command's own precondition. No page count either — pdf.js reports `numPages`
 * from these same bytes, and a second answer could only disagree with it.
 */
export interface PdfContents {
	path: string;
	/** Standard base64 of the whole file. */
	base64: string;
	/** Size on disk, in bytes. */
	size: number;
}

/**
 * Which element the viewer mounts for a media file (F7).
 *
 * Decided in Rust from the extension, not the bytes, because the bytes often
 * cannot tell: an `.m4a` and an `.mp4` are both `ftyp`. The container sniff
 * answers the other question — whether this is media at all.
 */
export type MediaKind = 'video' | 'audio';

/**
 * One playable file, and the permission to fetch it (F7, ADR-0056).
 * Mirrors the Rust `MediaProbe`.
 *
 * **Carries no bytes**, which is what separates it from `ImageContents` and
 * `PdfContents`. Video streams from a loopback server in the ranges the element
 * asks for, so all that crosses the bridge is the verdict and an address.
 */
export interface MediaProbe {
	/** The canonical path on disk. For the things that are about the *file* —
	 *  the tab, the reveal, the open in another app — and never for fetching. */
	path: string;
	/** Where the media element fetches this file from (ADR-0057): a loopback
	 *  address naming an opaque id and carrying the run's bearer token. The
	 *  only way to the bytes, and the reason the renderer needs no notion of
	 *  how they are served. */
	url: string;
	kind: MediaKind;
	/** The container's own type where the magic bytes name one, the type implied
	 *  by the extension where they do not. Unlike `ImageContents.mime` this is
	 *  not a promise that the bytes were recognised: an unrecognised container is
	 *  played anyway, and the element's error is what refuses it. */
	mime: string;
	/** Size on disk, in bytes. No cap to compare it against — it is here for the
	 *  viewer's footer. */
	size: number;
}

// ── IPC events (Rust → JS) ──────────────────────────────────────────────────

export interface IndexerProgressEvent {
	processed: number;
	total: number;
	phase: 'scanning' | 'parsing' | 'idle';
}

export interface SessionsChangedEvent {
	projectId: string;
	sessionIds: string[];
}

/**
 * The file the viewer has open changed on disk (F7).
 *
 * The path only: the renderer re-reads through `readFile` / `readImage` /
 * `readPdf`, so the refresh cannot show something a reopen wouldn't, and the
 * bytes of a file nobody is looking at any more never cross the bridge.
 */
export interface FileChangedEvent {
	path: string;
}

export interface TerminalDataEvent {
	id: TerminalId;
	bytesB64: string;
}

export interface TerminalStatusEvent {
	id: TerminalId;
	status: TerminalStatus;
	lastActivity: number;
}

export interface TerminalExitEvent {
	id: TerminalId;
	code: number | null;
	/** True when **factorai** killed this process — the quit, a session close, a
	 *  restart — rather than it ending on its own.
	 *
	 *  F23 answers the two differently: a shell you typed `exit` in loses its
	 *  chip, one the app killed comes back as a dead chip holding its cwd. The
	 *  exit code cannot tell them apart, and on the quit path this renderer may
	 *  not live long enough to reason about it. */
	killed: boolean;
	/** True when the core suspended this idle session: resumable, not dead. */
	suspended: boolean;
}

/** A session the core suspended and nobody has spawned since (`terminal.suspended`). */
export interface SuspendedSession {
	sessionId: string;
	agent: string;
	atMs: number;
}

// ── Git (F13) ──────────────────────────────────────────────────────────────

/** Which side of git a blob is read from. The worktree isn't here: that side is
 *  `readFile`, which already handles caps, binaries and lossy UTF-8. */
export type GitRev = 'head' | 'index';

/**
 * Which comparison a change row belongs to.
 *
 * A partly-staged file legitimately produces one row in `staged` and another in
 * `unstaged`, each with its own line counts — the only version where the numbers
 * add up (07-open-questions.md Q19).
 */
export type GitGroup = 'staged' | 'unstaged' | 'conflicted';

export type GitChangeKind =
	| 'modified'
	| 'added'
	| 'deleted'
	| 'renamed'
	| 'typechange'
	| 'untracked'
	| 'conflicted';

/** One row in the Changes tab. */
export interface GitChange {
	/** Absolute path on disk — what the viewer and `gitBlob` take. */
	path: string;
	/** Relative to the *project* root, so a change above the project reads
	 *  `../packages/types/index.ts` and is visibly not yours. */
	relPath: string;
	group: GitGroup;
	kind: GitChangeKind;
	/** Previous path for a rename, relative to the project like `relPath`. */
	oldRelPath: string | null;
	/** Null for binary deltas, for files over the stat cap, and for conflicted
	 *  rows — the row still exists, it just carries no counts. */
	additions: number | null;
	deletions: number | null;
	isBinary: boolean;
}

/** One checkout of a repository — the main working tree or a linked worktree
 *  (F21). Mirrors Rust `GitWorktree`.
 *
 *  **Every checkout git knows is a row, the broken ones included.** `locked`,
 *  `prunable` and `exists: false` are reported rather than filtered, because a
 *  session whose cwd is inside a checkout we hid resolves somewhere else with
 *  nothing on screen saying why. */
export interface GitWorktree {
	/** Absolute path of the checkout's working directory. */
	path: string;
	/** Git's own name for a linked worktree. Null for the main checkout, which
	 *  has no `.git/worktrees` entry. */
	name: string | null;
	/** Short branch name at this checkout's HEAD, null on a detached HEAD or an
	 *  unborn branch — exactly as `GitStatus.branch` is. */
	branch: string | null;
	/** Full SHA this checkout's HEAD resolves to, null on an unborn branch. */
	head: string | null;
	/** The repository's main working tree. A bare repository has none and so
	 *  contributes no row at all. */
	isMain: boolean;
	locked: boolean;
	prunable: boolean;
	/** The working directory is on disk. False is a checkout you can still see in
	 *  the list but cannot be shown. */
	exists: boolean;
}

/** A quick `✦` question for a one-shot `claude -p` (F35). Mirrors Rust `GitAgentTask`. */
export type GitAgentTask =
	| { kind: 'commitMessage' }
	| { kind: 'explainCommit'; sha: string }
	| { kind: 'findBugs'; sha: string }
	| { kind: 'releaseNote'; sha: string }
	| { kind: 'undoCommit'; sha: string }
	| { kind: 'summariseBranch'; branch: string; against: string }
	| { kind: 'explainConflict'; path: string }
	| { kind: 'request'; text: string };

/** One Git-mode write (F35, ADR-0089). Mirrors Rust `GitOp`; every write runs
 *  the system `git`, never `git2`. */
export type GitOp =
	| { kind: 'stage'; paths: string[] }
	| { kind: 'unstage'; paths: string[] }
	| { kind: 'discard'; paths: string[] }
	| { kind: 'applyPatch'; patch: string; cached: boolean; reverse: boolean }
	/** An empty `message` concludes a merge with git's prepared message. */
	| { kind: 'commit'; message: string; amend: boolean }
	| { kind: 'checkout'; branch: string }
	| { kind: 'createBranch'; name: string; at: string; checkout: boolean }
	| { kind: 'renameBranch'; from: string; to: string }
	| { kind: 'deleteBranch'; name: string }
	| { kind: 'merge'; branch: string }
	| { kind: 'rebase'; onto: string }
	| { kind: 'mergeAbort' }
	| { kind: 'rebaseAbort' }
	| { kind: 'rebaseContinue' }
	/** Only for "Undo rebase"; needs the full 40-character SHA. */
	| { kind: 'resetHardTo'; sha: string }
	| { kind: 'checkoutCommit'; sha: string }
	| { kind: 'createTag'; name: string; at: string }
	| { kind: 'cherryPick'; sha: string; mergeCommit?: boolean }
	| { kind: 'revert'; sha: string; mergeCommit?: boolean }
	| { kind: 'resetTo'; sha: string; mode: 'soft' | 'mixed' | 'hard' }
	| { kind: 'cherryPickAbort' }
	| { kind: 'cherryPickContinue' }
	| { kind: 'revertAbort' }
	| { kind: 'revertContinue' }
	| { kind: 'checkoutSide'; path: string; theirs: boolean }
	| { kind: 'fetch' }
	| { kind: 'pull' }
	| { kind: 'push'; setUpstream: boolean }
	| { kind: 'stashPush'; message: string | null }
	| { kind: 'stashApply'; index: number }
	| { kind: 'stashPop'; index: number }
	| { kind: 'stashDrop'; index: number };

/** What a write ran and said. Mirrors Rust `GitOpResult`. A non-zero exit
 *  resolves with `ok: false` (a conflict is a state, not an error); a missing
 *  `git`, a spawn failure or a timeout rejects. */
export interface GitOpResult {
	/** The command line as run, without the `-C <project>` the app adds. */
	command: string;
	ok: boolean;
	stdout: string;
	stderr: string;
}

/** One local branch. Mirrors Rust `GitBranch` (F35). */
export interface GitBranch {
	name: string;
	/** Full SHA of the branch tip. */
	sha: string;
	/** The remote-tracking branch it follows, e.g. `origin/main`. */
	upstream: string | null;
	ahead: number;
	behind: number;
	current: boolean;
}

/** The branches of one remote, without the `<remote>/` prefix. */
export interface GitRemoteBranches {
	remote: string;
	branches: string[];
}

export interface GitStash {
	index: number;
	message: string;
}

/** The Git view's sidebar lists. Mirrors Rust `GitRefs`. A project outside a
 *  repository, or a repository without commits, resolves with empty lists. */
export interface GitRefs {
	/** Branch HEAD is on; null when detached or unborn. */
	head: string | null;
	headSha: string | null;
	local: GitBranch[];
	remotes: GitRemoteBranches[];
	tags: string[];
	stashes: GitStash[];
}

/** What a repository is in the middle of. */
export type GitRepoOp = 'none' | 'merge' | 'rebase' | 'cherryPick' | 'revert';

/** Mirrors Rust `GitRepoState`. */
export interface GitRepoState {
	op: GitRepoOp;
	/** Absolute paths of files with unresolved conflicts, like `GitChange.path`. */
	conflicted: string[];
	/** Full SHA of `MERGE_HEAD` during a merge, of the commit being rebased onto,
	 *  of `CHERRY_PICK_HEAD` or `REVERT_HEAD` during those; null otherwise. */
	theirs: string | null;
}

export interface GitStatus {
	/** Working directory of the repository, null when the project isn't in one.
	 *  That is a success, not an error: "not versioned" is something the panel
	 *  renders. */
	repoRoot: string | null;
	/** Null on a detached HEAD or an unborn branch. */
	branch: string | null;
	/** Full SHA that HEAD resolves to, null on an unborn branch (F18).
	 *
	 *  `branch: null` conflated two states the header badge has to tell apart: a
	 *  detached HEAD, where there *is* a commit to name, and an unborn branch,
	 *  where there isn't. With this the badge shows a short SHA in the first case
	 *  and stays quiet in the second. */
	head: string | null;
	changes: GitChange[];
	/** Rows found before the cap, so the UI can say how many it isn't showing. */
	total: number;
	truncated: boolean;
}

// ── Git graph (F18) ────────────────────────────────────────────────────────

/** What kind of ref points at a commit, which is what decides its chip.
 *
 *  No `origin/HEAD`: it is a symbolic ref duplicating one we already return and
 *  the commonest cause of a row overflowing its chips, so it is dropped in the
 *  service rather than left for every consumer to know to ignore. */
export type GitRefKind = 'localBranch' | 'remoteBranch' | 'tag' | 'head';

export interface GitRef {
	/** Short name: `main`, `origin/main`, `v0.3.0`. */
	name: string;
	kind: GitRefKind;
	/** HEAD points here — lets the row draw `HEAD→main` as one chip. */
	isHead: boolean;
	/** For a local branch whose upstream is on this same commit, that upstream's
	 *  short name, so the pair collapses to `main ≡origin` instead of spending two
	 *  slots saying the same thing. Null when there is no upstream or it has
	 *  diverged — in which case the two refs are on different rows anyway and
	 *  there is nothing to crowd. */
	upstreamInSync: string | null;
}

/** How one lane line is drawn through a row.
 *
 *  Split by geometry rather than git meaning, because geometry is what the
 *  renderer needs. Naming them for merges and branches would invert in a
 *  newest-first walk: a lane converging on a commit from below is where a branch
 *  forked off, not where it merged. */
export type GitGraphEdgeKind =
	/** Neither starts nor ends here: top edge to bottom edge. */
	| 'through'
	/** Converges on this row's commit: top edge to the node. */
	| 'incoming'
	/** Leaves this row's commit: the node to the bottom edge. */
	| 'outgoing';

export interface GitGraphEdge {
	fromLane: number;
	toLane: number;
	/** Whose colour this segment takes. A converging branch keeps its own lane's
	 *  colour into the node, which is what makes it traceable back up the rail. */
	lane: number;
	kind: GitGraphEdgeKind;
}

/** One commit in the graph, laid out. No message body: at 300 commits a page
 *  that would be the bulk of the payload for something only the detail pane
 *  reads, and `gitCommit` serves that. */
export interface GitGraphCommit {
	/** Full 40-character SHA. */
	sha: string;
	shortSha: string;
	/** First line of the message. Empty for a commit with an empty message. */
	subject: string;
	authorName: string;
	/** Lower-cased and trimmed in Rust: an identity key rather than a display
	 *  string, since the row derives one avatar per distinct value. */
	authorEmail: string;
	/** Epoch milliseconds — git counts seconds, converted in Rust. */
	authorTime: number;
	commitTime: number;
	/** Full SHAs, first parent first. More than one means a merge. */
	parents: string[];
	refs: GitRef[];
	lane: number;
	edges: GitGraphEdge[];
}

/** One page of the graph. */
export interface GitGraph {
	/** Null when the project isn't in a repository — the same shape `GitStatus`
	 *  uses, for the same reason. */
	repoRoot: string | null;
	commits: GitGraphCommit[];
	/** Lanes live anywhere in the prefix walked so far, so one pitch can be
	 *  chosen for the whole list. Computed over the prefix rather than the page,
	 *  so it only ever grows as you load more and the rows above never reflow. */
	laneCount: number;
	/** Digest of the refs this page was walked against. If it changes between
	 *  pages, refetch from the first page rather than splicing a page walked
	 *  against different refs onto one that wasn't. */
	refsDigest: string;
	/** False when the walk ended before the limit — there is no further page.
	 *  Deliberately not a total: counting a 200 000-commit repository to render
	 *  "300 of N" costs a full walk on every poll. */
	hasMore: boolean;
	/** Which forge `origin` points at, so a remote-branch chip can wear the right
	 *  icon. Read from the remote's configured URL — a config read, not a network
	 *  one; nothing here contacts any forge. */
	remoteHost: RemoteHost;
}

/** The forge a remote URL names. Only ever picks an icon. */
export type RemoteHost = 'gitHub' | 'gitLab' | 'other';

/** One file touched by a commit.
 *
 *  `GitChange` minus `group`: a commit's diff is not staged, unstaged or
 *  conflicted, and labelling it one of those to reuse the type would be a lie in
 *  the payload to save an interface. The row *component* is shared instead. */
export interface GitCommitFile {
	path: string;
	relPath: string;
	kind: GitChangeKind;
	oldRelPath: string | null;
	additions: number | null;
	deletions: number | null;
	isBinary: boolean;
}

/** Everything the detail pane shows for one commit. */
export interface GitCommitDetail {
	sha: string;
	shortSha: string;
	subject: string;
	/** Everything after the subject, trimmed. Empty when there is no body. */
	body: string;
	authorName: string;
	authorEmail: string;
	authorTime: number;
	committerName: string;
	commitTime: number;
	parents: string[];
	/** The parent `files` is diffed against — the first parent, named here so the
	 *  UI can label it rather than re-deriving the convention. Null for a root
	 *  commit, whose files are all additions against the empty tree. */
	diffParent: string | null;
	files: GitCommitFile[];
	/** Files found before the cap, and whether it bit — a merge can legitimately
	 *  touch thousands. */
	total: number;
	truncated: boolean;
}

// ── Tauri command error shape ──────────────────────────────────────────────

export type AppError =
	| { kind: 'Io'; message: string }
	| { kind: 'Db'; message: string }
	| { kind: 'NotFound'; message: string }
	| { kind: 'InvalidInput'; message: string }
	| { kind: 'Process'; message: string }
	/** `gh` has no usable login for the host (F31). Answered with "run
	 *  `gh auth login`", not a generic toast. */
	| { kind: 'Unauthenticated'; message: string }
	/** A request `gh` made to GitHub failed: rate limit, network, SAML, a 422.
	 *  The remote's own words are in `message` (F31). */
	| { kind: 'Remote'; message: string }
	/** A Project Intelligence command refused (F33, ADR-0084). `message` is
	 *  `<code>: <detail>` with `code` one of {@link IntelligenceErrorCode}; use
	 *  `intelligenceErrorCode` to split it. */
	| { kind: 'Intelligence'; message: string }
	/** An SSH server presented a key no known_hosts file has (F45). `message` is
	 *  the SHA-256 fingerprint the human is asked to confirm before retrying
	 *  with it. */
	| { kind: 'HostKey'; message: string }
	/** What was asked about changed since it was last read: a file on disk
	 *  (nothing was written), a delegation already decided. */
	| { kind: 'Conflict'; message: string }
	/** The renderer's connection to qursor-core dropped before the answer: the
	 *  same request may succeed on the next one. Never sent by Rust; a refusal
	 *  that no retry would change stays `Process`. */
	| { kind: 'Disconnected'; message: string };

/**
 * A project's scheduled prompt (F22, ADR-0026). Mirrors the Rust `Routine`.
 *
 * The three "last" fields answer three different questions and folding them
 * together loses one: `lastFireAt` is the occurrence the scheduler **consumed**
 * (run or skipped), `lastRunAt` is when a session actually started, and
 * `lastSkippedAt` is when a fire was dropped because the previous session was
 * still live.
 */
export interface Routine {
	id: string;
	projectId: string;
	name: string;
	/** The 5-field expression. The preset picker and the `Custom…` field both
	 *  write this, so a schedule has one representation. */
	cron: string;
	/** The session's first message. */
	prompt: string;
	enabled: boolean;
	/** Null inherits the app-wide `routinesCatchupHours`; 0 never runs late. */
	catchupHours: number | null;
	lastFireAt: number | null;
	/** Written when the session **starts**, so a run kill-on-quit took still
	 *  counts as having happened (F22). */
	lastRunAt: number | null;
	lastSessionId: string | null;
	lastSkippedAt: number | null;
	lastError: string | null;
	createdAt: number;
	/** The session that created this routine over the IDE bridge (F22 slice 3,
	 *  ADR-0028). **Null means a human wrote it** — meaningful rather than
	 *  missing, since every row that predates the column came from the editor. */
	createdBySessionId: string | null;
	/** The session that last changed it, on the same terms. An agent may amend a
	 *  routine a human wrote, and this is the only thing that says so. */
	lastModifiedBySessionId: string | null;
	/** Derived per query from `cron`, never stored — epoch ms. */
	nextRunAt: number | null;
}

/** What `createRoutine` and `updateRoutine` accept. Run state is the runner's
 *  to write, so it is not part of this. */
export interface RoutineInput {
	projectId: string;
	name: string;
	cron: string;
	prompt: string;
	enabled: boolean;
	catchupHours: number | null;
}

/** What `runRoutineNow` did, and — when it did nothing — why (F22).
 *
 *  A manual run obeys the scheduler's own rules (the overlap skip, the
 *  concurrency cap), so the two paths cannot drift. What it owes on top is an
 *  answer: somebody is watching the button. */
export interface RunNowResult {
	outcome: 'started' | 'skipped' | 'capped' | 'failed';
	/** Set only when a session actually started. */
	sessionId: string | null;
	/** Why nothing started, in the words the row shows. */
	message: string | null;
}

/** `routine:fire` — the runner telling the renderer to start a session (F22).
 *
 *  Every row is written before this is emitted, the same write-then-emit
 *  ordering `session:worktree` follows: an event ahead of its row is a fact the
 *  next reload disagrees with. */
export interface RoutineFireEvent {
	routineId: string;
	routineName: string;
	projectId: string;
	sessionId: string;
	prompt: string;
	/** The project's folder, resolved by the runner. */
	cwd: string;
}

/** `agent-session:start` — an agent asked for a new session in its own project
 *  (`startSession`). Project and folder come from the caller. */
export interface AgentSessionStartEvent {
	delegationId?: string | null;
	autoApproved?: boolean;
	/** The session that asked, for a delegation (F50). */
	parentSessionId?: string | null;
	projectId: string;
	agent: AgentId;
	prompt: string;
	cwd: string;
}

/** Where a live cross-agent delegation is (F50). A delegation that finishes
 *  leaves the list: delegates are disposable. */
export type DelegationStatus = 'pendingApproval' | 'starting' | 'running';

/** One live delegation a session requested (F50). `sessionId` is the child's
 *  session: the delegation id until the child's agent hands back its own id. */
export interface Delegation {
	id: string;
	parentSessionId: string;
	sessionId: string;
	projectId: string;
	agent: AgentId;
	prompt: string;
	status: DelegationStatus;
	createdAt: number;
}

/** A finished delegate, kept only so the renderer can close its tab and keep
 *  its transcript out of the lists for the rest of this run (F50). */
export interface RetiredDelegate {
	sessionId: string;
	parentSessionId: string;
}

/** What `list_delegations` returns for one project (F50). */
export interface DelegationList {
	active: Delegation[];
	retired: RetiredDelegate[];
}

/** What `session.handoff` returns (F53, ADR-0150): the new session's id and
 *  the first message the target agent starts with, in the source's folder. */
export interface HandoffResult {
	sessionId: string;
	agent: AgentId;
	prompt: string;
	cwd: string;
	worktree: string | null;
	/** Transcript entries left out of the summary to fit its budget. */
	omitted: number;
	/** `sessionId` is an earlier session of the target agent, continued with
	 *  only what changed since it handed over (ADR-0152), not a new one. */
	resumed: boolean;
	/** The core already queued `prompt` into that session's live process
	 *  (ADR-0152): the renderer only goes there. */
	delivered: boolean;
}

/** What `session.handoffOrigin` returns for a continued session (F53). */
export interface HandoffOrigin {
	fromSessionId: string;
	fromAgent: AgentId;
	createdAt: number;
}

/** `routines:changed` — a project's routine list is no longer what the renderer
 *  has (F22 slice 3, ADR-0028).
 *
 *  Every routine write emits it, whichever caller made it. For the editor's own
 *  mutations that is a belt on braces — they invalidate optimistically already.
 *  For a write that arrived over the IDE bridge it is the only thing that stops
 *  an open Routines tab showing a list that is no longer true.
 *
 *  It carries the project rather than the routine because every reader is a list
 *  keyed by project, and a client that has to refetch anyway gains nothing from
 *  knowing which row moved. */
export interface RoutinesChangedEvent {
	projectId: string;
}

/** One Claude identity, isolated by config directory (F25, ADR-0036). Mirrors
 *  the Rust `Profile`.
 *
 *  A profile is a name plus a directory. It holds no credential — the directory
 *  does, put there by the CLI when the user logged in, which is why creating a
 *  profile stops at making the directory empty. */
export interface Profile {
	id: string;
	/** Which agent this is an identity for (F25, F30). */
	agent: AgentId;
	name: string;
	configDir: string;
	/** Every project with no assignment for this agent spawns under it. Exactly
	 *  one per agent, enforced by a partial unique index in migration 0017. */
	isDefault: boolean;
	/** **The** default (F30, ADR-0061): its agent's default and the agent an
	 *  unassigned project runs. One across every agent; the star in Profiles. */
	isAppDefault: boolean;
	/** The directory is not on disk — unmounted, renamed, deleted. Not an error
	 *  state: the scan skips such a profile rather than reaping its sessions, and
	 *  the next spawn recreates the directory, where the CLI asking for a login is
	 *  the correct and visible outcome. */
	missing: boolean;
	createdAt: number;
}

/** What `createProfile` accepts. `isDefault` is not part of it: promotion goes
 *  through `setDefaultProfile`, which has to clear the old default in the same
 *  transaction. */
export interface ProfileInput {
	name: string;
	configDir: string;
	/** Which agent the profile is for (F30, ADR-0061 § 5). Chosen in the form,
	 *  fixed for life; absent means Claude. */
	agent?: AgentId;
}

/** `profiles:changed` — the profile list is different, so re-read it (F25).
 *
 *  No payload: there are a handful of rows and every reader wants all of them.
 *  What the event buys is the half a renderer cannot do for itself — the indexer
 *  re-reads profiles off it, which is what makes a new profile's sessions appear
 *  at all. */
export type ProfilesChangedEvent = Record<string, never>;

// ── Usage limits (usage monitor) ────────────────────────────────────────────

/** One rate-limit window. `resetsAt` is epoch ms, or null when unknown (or the
 *  window already reset and nothing newer has been seen). */
export interface UsageWindow {
	usedPercent: number;
	resetsAt: number | null;
}

/** A per-model limit, e.g. a weekly Opus cap. */
export interface ModelLimit {
	label: string;
	window: UsageWindow;
}

/** Where a reading came from. */
export type GoKeySource = 'saved' | 'environment';

export type GoQuotaStatus =
	| 'noKey'
	| 'available'
	| 'rejectedKey'
	| 'missingEntitlement'
	| 'unavailable';
export interface GoKeyUpdate {
	source: GoKeySource | null;
	status: GoQuotaStatus;
}

export type UsageSource = 'statusLine' | 'codexLog' | 'codexAppServer' | 'claudeApi' | 'openCodeGo';

/** The latest known limits for one profile. `usage:changed` carries the whole
 *  list, and `get_usage` returns the same. */
export interface ProviderUsage {
	agent: string;
	profileId: string;
	profileName: string;
	isDefault: boolean;
	fiveHour: UsageWindow | null;
	weekly: UsageWindow | null;
	perModel: ModelLimit[];
	source: UsageSource;
	updatedAt: number;
}

/** Percent used from which a usage bar turns amber and red, in the status bar
 *  and the taskbar widget. Stored as two settings (`usageWarnPercent`,
 *  `usageCriticalPercent`); unset or invalid reads as these defaults, and a
 *  warn at or above the critical is invalid. */
export interface UsageThresholds {
	warn: number;
	critical: number;
}

/** The taskbar widget's layout, in `<data dir>/taskbar_widget.json` (Windows).
 *  Mirrors `platform::taskbar_widget::config::WidgetConfig`; every field has a
 *  default on the Rust side. Lengths are logical pixels. */
export interface TaskbarWidgetConfig {
	/** From the widget's right edge to the notification area. */
	gap: number;
	width: number;
	show: {
		fiveHourBar: boolean;
		fiveHourPercent: boolean;
		fiveHourReset: boolean;
		weeklyBar: boolean;
		weeklyPercent: boolean;
		weeklyReset: boolean;
	};
	/** In draw order. `profileId: null` is the agent's default profile. */
	agents: { agent: AgentId; visible: boolean; profileId: string | null }[];
	layout: 'rows' | 'inline';
	labels: 'letter' | 'name';
	fontPx: number;
	/** Which taskbar the text is drawn for: `light` is dark text. */
	theme: 'auto' | 'light' | 'dark';
	/** 0 is none. */
	backgroundOpacity: number;
	/** `#RRGGBB`. `normal: null` is the text colour at 70%. */
	colors: { normal: string | null; warn: string; critical: string };
	click: 'focus' | 'details' | 'none';
}

/** Tokens and estimated list-price cost of one session. `costUsd` is null when
 *  a model in the session has no known price. */
/** One entry
 of the agent's plan (F40). Mirrors Rust `PlanItem`. */
export interface PlanItem {
	content: string;
	/** `pending`, `in_progress` or `completed`, as the agent wrote it. */
	status: string;
}

export interface SessionUsage {
	sessionId: string;
	model: string | null;
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	/** Already counted inside `outputTokens`. */
	reasoningTokens: number;
	totalTokens: number;
	costUsd: number | null;
}

// ── Pull requests, read through the user's `gh` (F31, ADR-0077) ────────────

/** Why the pull-request panel can or cannot show anything. `gh_status` never
 *  rejects: every problem is one of these. */
export type GhState =
	| 'ready'
	| 'notInstalled'
	| 'tooOld'
	| 'notAuthenticated'
	| 'notRepository'
	| 'noOrigin'
	| 'notGitHub'
	| 'unreachable';

/** The repository `origin` names, or, with no `origin`, the only GitHub remote
 *  that is not `upstream`. */
export interface GhRepo {
	/** `github.com`, or a GitHub Enterprise host. */
	host: string;
	owner: string;
	name: string;
	/** `host/owner/name` — what `gh --repo` takes, and the cache key for
	 *  everything about this repository. Show `owner/name`, not this. */
	slug: string;
	/** `https://host/owner/name`, for "Open on GitHub". */
	webUrl: string;
	/** The git remote this was read from: `origin` unless the repository has none. */
	remote: string;
}

export interface GhStatus {
	state: GhState;
	binaryPath: string | null;
	version: string | null;
	/** The signed-in user on `repo.host`, when known. */
	login: string | null;
	repo: GhRepo | null;
	/** Working tree of the repository the project sits in. `PrFile.path` is
	 *  absolute under it. */
	repoRoot: string | null;
	/** A sentence for the empty state: the fix, or `gh`'s own words. */
	message: string | null;
}

export type PrState = 'open' | 'closed' | 'merged';
export type PrStateFilter = PrState | 'all';
export type CheckState = 'success' | 'failure' | 'pending' | 'skipped' | 'neutral' | 'cancelled';

/** The list row's rollup. Skipped and neutral checks count as `passed`;
 *  cancelled counts as `failed`. */
export interface PrChecksSummary {
	state: 'success' | 'failure' | 'pending' | 'none';
	total: number;
	passed: number;
	failed: number;
	pending: number;
}

/** One row of the list. Timestamps are epoch ms. */
export interface PrSummary {
	number: number;
	title: string;
	/** Login; `ghost` for a deleted account. */
	author: string;
	authorIsBot: boolean;
	state: PrState;
	isDraft: boolean;
	baseRefName: string;
	headRefName: string;
	/** Full 40-hex id of the head commit. */
	headRefOid: string;
	isCrossRepository: boolean;
	/** Owner of the head repository; null when the fork was deleted. */
	headOwner: string | null;
	createdAt: number;
	updatedAt: number;
	reviewDecision: 'approved' | 'changesRequested' | 'reviewRequired' | null;
	checks: PrChecksSummary;
	additions: number;
	deletions: number;
	changedFiles: number;
	url: string;
	/** The signed-in user is among the requested reviewers (users, not teams). */
	reviewRequestedFromViewer: boolean;
}

export interface PrCheck {
	name: string;
	/** The workflow a check run belongs to; null for a commit status. */
	workflow: string | null;
	state: CheckState;
	url: string | null;
	/** Epoch ms; null while running and for commit statuses. */
	completedAt: number | null;
}

export interface PrReview {
	author: string;
	state: 'approved' | 'changesRequested' | 'commented' | 'dismissed' | 'pending';
	submittedAt: number | null;
	body: string;
	commitOid: string | null;
}

export interface PrDetail extends PrSummary {
	body: string;
	baseRefOid: string;
	/** What the diff is taken against — GitHub's "Files changed" base. Read the
	 *  old side of every file at this commit. */
	mergeBaseOid: string;
	mergeable: 'mergeable' | 'conflicting' | 'unknown';
	checkRuns: PrCheck[];
	latestReviews: PrReview[];
	/** Requested reviewers: user logins, and teams as `@slug`. */
	reviewRequests: string[];
	labels: string[];
	viewerIsAuthor: boolean;
}

/** Lines a review comment may anchor to, per side, as inclusive
 *  `[start, end]` ranges — one per hunk. */
export interface CommentableLines {
	/** Old-file line numbers (context and deleted lines). */
	left: [number, number][];
	/** New-file line numbers (context and added lines). */
	right: [number, number][];
}

export interface PrFile {
	/** Absolute, under `GhStatus.repoRoot`. */
	path: string;
	/** Relative to the **repository root** (not the project folder): the path
	 *  `ghPrBlob` takes. */
	relPath: string;
	/** The path before a rename or copy. */
	oldRelPath: string | null;
	status: 'added' | 'removed' | 'modified' | 'renamed' | 'copied' | 'changed' | 'unchanged';
	kind: GitChangeKind;
	additions: number;
	deletions: number;
	/** GitHub sent no patch for a file that changed lines (too large, or
	 *  binary): nothing in it is commentable. */
	noPatch: boolean;
	commentable: CommentableLines;
}

export interface PrFiles {
	files: PrFile[];
	/** The pull request's own `changedFiles`. */
	total: number;
	/** GitHub lists at most 3000 files; `total` is larger than `files.length`. */
	truncated: boolean;
}

/** Which side of a diff a review comment is anchored to. */
export type DiffSide = 'LEFT' | 'RIGHT';

/** One inline review comment already on a pull request. */
export interface PrComment {
	id: number;
	author: string;
	body: string;
	/** Relative to the repository root. */
	path: string;
	/** `null` once the commented line is gone from the pull request's diff. */
	line: number | null;
	side: DiffSide | null;
	startLine: number | null;
	startSide: DiffSide | null;
	commitOid: string;
	/** Epoch milliseconds. */
	createdAt: number;
	/** The comment this one replies to, when it is part of a thread. */
	inReplyTo: number | null;
	url: string;
	/** The commented line is gone from the latest diff (`line` is `null`). */
	outdated: boolean;
}

export type ReviewEvent = 'APPROVE' | 'REQUEST_CHANGES' | 'COMMENT';

/** One line comment in a review being submitted. */
export interface DraftComment {
	/** Relative to the repository root. */
	path: string;
	/** The last line of the range. */
	line: number;
	side: DiffSide;
	startLine: number | null;
	startSide: DiffSide | null;
	body: string;
}

/** A whole review, from the Review tab: the only write the app makes to GitHub
 *  (ADR-0077). */
export interface ReviewSubmission {
	/** The head commit the comments were written against. */
	commitOid: string;
	event: ReviewEvent;
	body: string;
	comments: DraftComment[];
}

export interface SubmittedReview {
	id: number;
	url: string;
	/** GitHub's word: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`. */
	state: string;
}

/** What checking a pull request out would do, before it does it (F31 P4,
 *  ADR-0079). Mirrors Rust `PrCheckoutPlan`. */
export interface PrCheckoutPlan {
	/** The repository's main checkout. The fetch and `worktree add` run there and
	 *  never modify it. */
	mainPath: string;
	/** Where the new worktree would go: next to the main checkout. */
	worktreePath: string;
	/** `pr/<number>`. */
	branch: string;
	/** A linked worktree already on `pr/<number>` or at the head commit. */
	existing: GitWorktree | null;
	/** A local branch `pr/<number>` exists. */
	branchExists: boolean;
	/** The commit that branch points at, when it exists. */
	branchAt: string | null;
	/** The head lives in a fork. */
	fromFork: boolean;
	/** Owner of the head repository; null when the fork was deleted. */
	headOwner: string | null;
	/** The pull request's head commit now. */
	headOid: string;
}

// ── Project Intelligence (F33, ADR-0084) ───────────────────────────────────
//
// Field names are camelCase; enum values are snake_case, the spelling the
// analysis contract and the SQLite columns already use. Mirrors
// `models/intelligence.rs`.

/**
 * The reasons an intelligence command refuses, as the `code` in an
 * `AppError` of kind `Intelligence` (`message` is `"<code>: <detail>"`).
 *
 * Run-level codes (`timeout`, `invalid_output`, `provider_*`, ...) are not here:
 * they arrive on {@link IntelligenceRun.errorCode}, not as a rejected command.
 */
export type IntelligenceErrorCode =
	/** The switch is off. Nothing runs and nothing is read. */
	| 'disabled'
	| 'project_not_found'
	/** The project's folder is not on disk. */
	| 'project_missing'
	| 'candidate_not_found'
	| 'run_not_found'
	/** An analysis of this project is already running. */
	| 'run_in_progress'
	/** No completed sessions to analyse. */
	| 'no_data'
	/** The sessions changed since the preview: preview again. */
	| 'preview_stale'
	/** The move is not allowed from the candidate's status. */
	| 'invalid_state'
	/** Only an `instruction` can be prepared as a file change. */
	| 'not_instruction'
	/** Prepare the change before recording a Save. */
	| 'not_prepared'
	/** The file on disk is not what was saved: it changed, or the hash differs. */
	| 'file_conflict'
	/** The file does not hold the change yet (or, for a revert, still does). */
	| 'not_saved'
	/** The target is outside the project, a broken link, or not UTF-8 text. */
	| 'unsafe_target'
	| 'target_too_large';

/** Why a run did not complete, or why a completed one is degraded. */
export type IntelligenceRunErrorCode =
	| 'invalid_output'
	| 'timeout'
	| 'cancelled'
	| 'disabled'
	| 'interrupted'
	| 'output_too_large'
	| 'provider_failed'
	| 'provider_unauthenticated'
	/** On a failed run: the provider vanished mid-run. On a *completed*
	 *  `signals_only` run: it was asked for and could not be used. */
	| 'provider_unavailable'
	| 'provider_unsafe'
	| 'internal';

export type ProblemKind =
	| 'project_convention'
	| 'recurring_correction'
	| 'verification_gap'
	| 'workflow_hint';

export type ActionKind =
	| 'instruction'
	| 'test_suggestion'
	| 'script_suggestion'
	| 'manual_followup';

export type SignalType =
	| 'user_correction'
	| 'tool_failure'
	| 'retry_after_failure'
	| 'repeated_instruction';

/** `dismissed` and `reverted` are terminal. A verification is an event, never a
 *  status. */
export type CandidateStatus = 'proposed' | 'dismissed' | 'implemented' | 'retained' | 'reverted';

export type IntelligenceRunState = 'running' | 'completed' | 'failed' | 'cancelled';

/** `no_change` is a legitimate result ("nothing justified"), not a candidate.
 *  `signals_only` means no model looked: the signals are *unreviewed*. */
export type IntelligenceRunOutcome = 'candidates' | 'no_change' | 'signals_only';

export type ImprovementEventType =
	| 'proposed'
	| 'evidence_added'
	| 'dismissed'
	| 'follow_up'
	| 'implemented'
	| 'verification'
	| 'retained'
	| 'reverted';

export type VerificationOutcome = 'passed' | 'failed' | 'inconclusive';

export type ChangeKind = 'instruction' | 'revert';

/** `ready` carries a patch; `duplicate` and `conflict` carry the reason there is
 *  none. */
export type ChangeStatus = 'ready' | 'duplicate' | 'conflict';

/** Where an observation sits in its transcript. */
export interface EvidenceLocator {
	/** 1-based physical line in the transcript file. */
	line: number;
	/** The agent's own ordinal for the line (Codex). */
	ordinal: number | null;
	/** The agent's own id for the event (Claude `uuid`, Codex `call_id`). */
	eventId: string | null;
}

/** One observation that would be sent to the provider, shown in the preview so
 *  it can be excluded by `evidenceId`. */
export interface SignalPreview {
	evidenceId: string;
	sessionId: string;
	sessionTitle: string | null;
	sourceAgent: AgentId;
	signalType: SignalType;
	/** Redacted, at most 280 characters: exactly what would leave the machine. */
	excerpt: string;
	/** Redacted, at most 160 characters. */
	context: string | null;
	locator: EvidenceLocator;
}

export interface AgentSessionCount {
	agent: AgentId;
	sessions: number;
}

export interface InstructionFilePreview {
	/** Relative to the project root. */
	path: string;
	bytes: number;
	/** Bytes of it included in the payload (redacted). */
	includedBytes: number;
	truncated: boolean;
}

/** The analysis provider and whether it can run now. */
export interface IntelligenceProviderInfo {
	id: string;
	displayName: string;
	/** A local CLI is not local inference: `true` means excerpts leave the machine
	 *  and a run needs `consentRemote`. */
	remote: boolean;
	available: boolean;
	version: string | null;
	binaryPath: string | null;
	/** Why it is unavailable: `not_installed`, `missing_flag`, `probe_failed`. */
	reason: 'not_installed' | 'missing_flag' | 'probe_failed' | null;
	detail: string | null;
}

export interface AnalysisPreview {
	projectId: string;
	sessionLimit: number;
	/** Sessions whose transcripts were read. */
	sessionCount: number;
	byAgent: AgentSessionCount[];
	/** Newer sessions skipped because a terminal is still running them. */
	excludedRunning: number;
	/** Sub-agent transcripts: never independent evidence. */
	excludedSubagents: number;
	unreadable: number;
	signals: SignalPreview[];
	signalsCapped: boolean;
	/** Size of the evidence part of the payload, in bytes. */
	estimatedPayloadBytes: number;
	instructionFile: InstructionFilePreview | null;
	provider: IntelligenceProviderInfo;
	/** Pins this exact set of signals; pass it to `start_analysis`. */
	previewHash: string;
}

export interface AnalysisRequest {
	projectId: string;
	/** 1 to 50; default 20. */
	sessionLimit?: number | null;
	/** The person agreed that the previewed excerpts may be processed by the
	 *  provider. `false` runs offline: signals only, no process started. */
	consentRemote: boolean;
	/** Signals removed from the preview. */
	excludedEvidenceIds?: string[];
	previewHash: string;
	/** Send the existing instruction file (bounded, redacted) too. */
	includeInstructionFile?: boolean;
}

export interface StartedRun {
	runId: string;
}

export interface IntelligenceRun {
	id: string;
	projectId: string;
	state: IntelligenceRunState;
	/** `null` until the run completes. */
	outcome: IntelligenceRunOutcome | null;
	/** The provider that analysed it; `null` for a signals-only run. */
	provider: string | null;
	sessionCount: number;
	signalCount: number;
	candidateCount: number;
	/** Candidates the model proposed that validation rejected. */
	droppedCount: number;
	payloadBytes: number;
	startedAt: number;
	endedAt: number | null;
	errorCode: IntelligenceRunErrorCode | null;
	errorMessage: string | null;
}

export interface IntelligenceRunDetail {
	run: IntelligenceRun;
	/** For a `signals_only` run these are *unreviewed* observations and must not
	 *  be presented as insights. */
	signals: EvidenceView[];
}

/** The switch, and (only while it is on) the provider's availability. */
export interface IntelligenceStatus {
	enabled: boolean;
	provider: IntelligenceProviderInfo | null;
}

export interface EvidenceView {
	evidenceId: string;
	sessionId: string;
	sessionTitle: string | null;
	/** The session is still in the index. When `false`, `excerpt` and `context`
	 *  are `null`: the words were removed with the session. */
	sessionAvailable: boolean;
	sourceAgent: AgentId;
	signalType: SignalType;
	excerpt: string | null;
	context: string | null;
	locator: EvidenceLocator;
	fingerprint: string;
	observedAt: number;
}

/** A line already in the instruction file that says what a candidate would add. */
export interface DuplicateHint {
	/** Relative to the project root. */
	path: string;
	line: number;
	text: string;
}

export interface ImprovementEvent {
	/** Increasing: the order things happened in. */
	id: number;
	eventType: ImprovementEventType;
	/** `passed` / `failed` / `inconclusive` for a verification; `on` / `off` for a
	 *  follow-up flag. */
	outcome: string | null;
	method: string | null;
	note: string | null;
	artifactPath: string | null;
	beforeHash: string | null;
	afterHash: string | null;
	createdAt: number;
}

/** What was recorded when the change was saved. */
export interface ImplementationRecord {
	/** Absolute, canonical. */
	targetPath: string;
	relativePath: string;
	beforeHash: string | null;
	afterHash: string;
	createdFile: boolean;
	implementedAt: number;
}

export interface ImprovementCandidate {
	id: string;
	projectId: string;
	latestRunId: string | null;
	problemKind: ProblemKind;
	actionKind: ActionKind;
	title: string;
	problem: string;
	recommendation: string;
	rationale: string;
	limitations: string | null;
	status: CandidateStatus;
	/** Fewer than two independent sessions: a hypothesis, not a pattern. */
	hypothesis: boolean;
	/** Set when the backend weakened what the model claimed, and why. */
	downgradeNote: string | null;
	followUp: boolean;
	/** Distinct sessions among the evidence, computed by the backend. */
	independentSessions: number;
	/** An instruction already covering this was found. */
	duplicate: DuplicateHint | null;
	evidence: EvidenceView[];
	/** Oldest first. */
	events: ImprovementEvent[];
	implementation: ImplementationRecord | null;
	createdAt: number;
	updatedAt: number;
}

export interface VerificationInput {
	candidateId: string;
	/** 1 to 200 characters: how it was checked. */
	method: string;
	outcome: VerificationOutcome;
	note?: string | null;
}

export interface ChangeConflict {
	reason: string;
	currentHash: string | null;
	recordedHash: string | null;
	/** What to do by hand. */
	manualInstructions: string;
}

/**
 * A change the person may review and save. **Preparing it wrote nothing.**
 *
 * Open `targetPath` in the viewer with `proposedContent` as the draft; when the
 * person presses Save (the existing `write_file`), call `record_implementation`
 * (or `record_revert`) with `targetPath` and `proposedHash`.
 */
export interface PreparedChange {
	candidateId: string;
	kind: ChangeKind;
	status: ChangeStatus;
	/** Absolute and canonical, inside the project root. */
	targetPath: string;
	relativePath: string;
	/** `false`: saving creates the file (the viewer cannot open it yet). */
	exists: boolean;
	createdFile: boolean;
	/** sha256 of the file now; `null` when it does not exist. */
	baseHash: string | null;
	proposedContent: string | null;
	/** sha256 of `proposedContent`. */
	proposedHash: string | null;
	/** The exact text added (instruction) or removed (revert). */
	appendedBlock: string | null;
	/** Unified diff from the current file to `proposedContent`. */
	diff: string | null;
	note: string | null;
	duplicateOf: DuplicateHint | null;
	conflict: ChangeConflict | null;
}

/** `intelligence:progress` */
export interface IntelligenceProgressEvent {
	runId: string;
	projectId: string;
	phase: 'analyzing' | 'validating' | 'saving';
	sessionsDone: number;
	sessionsTotal: number;
	signals: number;
}

/** `intelligence:run-finished`: once per run, after its row is final. */
export interface IntelligenceRunFinishedEvent {
	runId: string;
	projectId: string;
	state: IntelligenceRunState;
	outcome: IntelligenceRunOutcome | null;
	errorCode: IntelligenceRunErrorCode | null;
	candidateCount: number;
	signalCount: number;
}

/** `intelligence:changed`: refetch `list_improvements` for the project. */
export interface IntelligenceChangedEvent {
	projectId: string;
	candidateId: string | null;
}

// Canvas (F44, ADR-0103)

/** One `<project>/canvas/*.canvas` file. `relPath` is `/`-separated. */
export interface CanvasEntry {
	projectId: string;
	path: string;
	relPath: string;
	slug: string;
	title: string;
	modifiedMs: number;
}

/** `write_canvas`: `Conflict` when the disk no longer holds what the edit was
 *  based on; `diskSha256` is `null` when the file is gone. */
export type CanvasWriteOutcome =
	| { kind: 'Written'; sha256: string }
	| { kind: 'Conflict'; diskSha256: string | null };

export interface CanvasRead {
	contents: string;
	sha256: string;
}

/** A canvas that has a live session, for the origin strip. */
export interface CanvasOrigin {
	sessionId: string;
	relPath: string;
	title: string;
}

/** `canvas:changed` */
export interface CanvasChangedEvent {
	path: string;
}

// ── Servers (F45, ADR-0105, ADR-0106) ──────────────────────────────────────

export type ServerEnvironment = 'dev' | 'staging' | 'prod';
/** What an agent may do in this server's terminals (F46). */
export type AgentPolicy = 'free' | 'confirm' | 'readonly';
export type ServerAuth = 'password' | 'key' | 'keyFile' | 'agent' | 'system';

/** Where a server is kept: this computer's database, or a `.server` file in a
 *  project's `servers/` folder. */
export type ServerSource =
	| { kind: 'local' }
	/** `sha256` is the file as last read; an edit sends it back as `baseSha`. */
	| { kind: 'project'; projectId: string; relPath: string; sha256: string };

/** A saved server. Mirrors the Rust `Server`; carries no secret, only whether
 *  the vault holds one. */
export interface Server {
	id: string;
	name: string;
	host: string;
	port: number;
	username: string;
	startDir: string | null;
	folderId: string | null;
	environment: ServerEnvironment;
	agentPolicy: AgentPolicy;
	auth: ServerAuth;
	keyPath: string | null;
	/** Tabs live in tmux sessions on the server, when it has tmux (F49). */
	persistent: boolean;
	/** Tabs run on the server's own qursor-core, through `host.connect` (F51). */
	coreHost: boolean;
	hasPassword: boolean;
	hasPrivateKey: boolean;
	hasPassphrase: boolean;
	connected: boolean;
	source: ServerSource;
}

/** The server form. Secret fields are write-only: `''` clears one, absent
 *  leaves it as it is. */
export interface ServerInput {
	id?: string;
	name: string;
	host: string;
	port: number;
	username: string;
	startDir?: string | null;
	folderId?: string | null;
	/** Absent/null keeps the server's current home (a new one goes to this
	 *  computer); `''` is this computer; a project id is that project. */
	home?: string | null;
	/** A project server's `source.sha256` when the form opened: the write is
	 *  refused if the file no longer holds it. */
	baseSha?: string | null;
	environment: ServerEnvironment;
	agentPolicy: AgentPolicy;
	auth: ServerAuth;
	keyPath?: string | null;
	persistent?: boolean;
	coreHost?: boolean;
	password?: string;
	privateKey?: string;
	passphrase?: string;
}

export interface ServerFolder {
	id: string;
	name: string;
	/** The project whose `servers/` folder this is; null for this computer's. */
	projectId: string | null;
}

/** A `.server` file that is not listed as a server. */
export interface ServerFileProblem {
	projectId: string;
	relPath: string;
	kind: 'broken' | 'duplicate' | 'noId';
	message: string;
}

export interface ServerBook {
	folders: ServerFolder[];
	servers: Server[];
	problems: ServerFileProblem[];
}

/** One concrete `Host` of `~/.ssh/config`, offered for import. */
export interface SshConfigHost {
	alias: string;
	host: string;
	port: number;
	username: string | null;
	identityFile: string | null;
	/** Uses `ProxyJump`/`ProxyCommand`: import it with `system` auth. */
	needsSystemSsh: boolean;
}

export interface VaultStatus {
	mode: 'keychain' | 'masterPassword';
	locked: boolean;
	keychainError: string | null;
}

/** How a terminal is lent to an agent session (F46). */
export type LinkMode = 'shared' | 'own';

/** An agent started or finished a command in a lent terminal (F46). */
export interface AgentRunEvent {
	terminalId: string;
	sessionId: string;
	command: string;
	running: boolean;
}

/** An agent command waiting for the human (F46, ADR-0110). */
export interface ConfirmEvent {
	id: string;
	serverId: string;
	serverName: string;
	terminalId: string;
	sessionId: string;
	command: string;
	/** Keys to press rather than a command line. */
	keys: boolean;
	/** A command line the human may edit before it runs; file operations and
	 *  keys are run or refused as they are. */
	editable: boolean;
	production: boolean;
}

/** One entry of a server directory, over SFTP (F47). */
export interface RemoteEntry {
	name: string;
	isDir: boolean;
	isSymlink: boolean;
	size: number;
	/** Seconds since the epoch. */
	mtime: number | null;
}

export interface RemoteListing {
	/** The directory, canonical. */
	path: string;
	entries: RemoteEntry[];
	truncated: boolean;
}

/** A saved local port forward on a server (F48). */
export interface Tunnel {
	/** Empty when saving a new one. */
	id: string;
	serverId: string;
	label: string;
	localPort: number;
	destHost: string;
	destPort: number;
	/** Listening right now. */
	running: boolean;
}

export * from './core';
