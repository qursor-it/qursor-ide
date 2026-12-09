import { AGENTS } from '@lib/agents';
import type {
	AnalysisPreview,
	AnalysisRequest,
	AppError,
	CanvasChangedEvent,
	CanvasEntry,
	CanvasOrigin,
	CanvasRead,
	CanvasWriteOutcome,
	ClaudeCliStatus,
	DirListing,
	FileChangedEvent,
	FileContents,
	GhStatus,
	GitAgentTask,
	GitCommitDetail,
	GitGraph,
	GitOp,
	GitOpResult,
	GitRefs,
	GitRepoState,
	GitRev,
	GitStatus,
	GitWorktree,
	ImageContents,
	ImportCandidate,
	IdeOpenFileEvent,
	IdeStatusEvent,
	ImprovementCandidate,
	IndexerProgressEvent,
	ImprovementEvent,
	IntelligenceChangedEvent,
	IntelligenceProgressEvent,
	IntelligenceProviderInfo,
	IntelligenceRunDetail,
	IntelligenceRunFinishedEvent,
	IntelligenceStatus,
	MediaProbe,
	Mention,
	PathKind,
	PlanItem,
	PdfContents,
	PrCheckoutPlan,
	PrComment,
	PrDetail,
	PrFiles,
	PreparedChange,
	PrStateFilter,
	PrSummary,
	Profile,
	ProfileInput,
	ProfilesChangedEvent,
	Project,
	ProviderUsage,
	TaskbarWidgetConfig,
	QuitRequestedEvent,
	ReviewSubmission,
	Routine,
	RoutineFireEvent,
	AgentSessionStartEvent,
	DelegationList,
	HandoffOrigin,
	HandoffResult,
	GoKeySource,
	GoKeyUpdate,
	RoutinesChangedEvent,
	RoutineInput,
	RunNowResult,
	SearchHit,
	RunningSubagent,
	SessionPage,
	SessionSummary,
	SessionUsage,
	SessionWorktreeEvent,
	AgentRunEvent,
	RemoteListing,
	Tunnel,
	ConfirmEvent,
	CoreEvent,
	LinkMode,
	Server,
	ServerBook,
	ServerFolder,
	ServerInput,
	SshConfigHost,
	VaultStatus,
	SessionsChangedEvent,
	SettingKey,
	ShellSpawnOpts,
	SopsStatus,
	SpawnOpts,
	StartedRun,
	SuspendedSession,
	TerminalExitEvent,
	UpdateCheck,
	TerminalId,
	TerminalStatusDto,
	TerminalStatusEvent,
	UiSnapshot,
	SidebarOrder,
	SidebarRow,
	AgentId,
	SessionAdoptedEvent,
	Spawned,
	SubmittedReview,
	VerificationInput,
} from '@factorai/types';
import { invoke as tauriInvoke } from '@tauri-apps/api/core';
import { type UnlistenFn, listen as tauriListen } from '@tauri-apps/api/event';
import { type DragDropEvent, getCurrentWebview } from '@tauri-apps/api/webview';
import { DEFAULT_TASKBAR_WIDGET } from '@lib/taskbarWidget';
import { coreClient, type Payload } from '@lib/core/client';

export type { DragDropEvent };

/// True when running inside a Tauri webview (window.__TAURI_INTERNALS__ is
/// injected). False under plain `vite dev` — the mocks below kick in.
///
/// Exported so features that talk to a plugin rather than to our own commands
/// (the updater, F14) can no-op in browser-only mode instead of importing a
/// plugin that has nothing to talk to.
export function isTauri(): boolean {
	return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

async function invoke<T>(name: string, args?: Record<string, unknown>): Promise<T> {
	if (isTauri()) return tauriInvoke<T>(name, args);
	return mockInvoke<T>(name, args);
}

async function listen<T>(name: string, handler: (payload: T) => void): Promise<UnlistenFn> {
	if (isTauri()) return tauriListen<T>(name, (e) => handler(e.payload));
	return mockListen<T>(name, handler);
}

/** A call into qursor-core, which owns every terminal (design §3). */
function core<T>(method: string, params?: unknown): Promise<T> {
	return coreClient().request<T>(method, params);
}

/** A qursor-core event, under the `listen` signature the callers already use. */
async function onCore<E extends CoreEvent['event']>(
	event: E,
	cb: (payload: Payload<E>) => void,
): Promise<UnlistenFn> {
	return coreClient().on(event, cb);
}

/** The slot this connection reads a terminal on, for a caller that holds only
 *  its id. Attaching is idempotent in the core, so an attached terminal answers
 *  with the slot it already has. */
async function terminalSlot(id: TerminalId): Promise<number> {
	return (await core<{ slot: number }>('terminal.attach', { terminalId: id })).slot;
}

export const cmd = {
	/** The workspace: folders you added. Never anything Claude merely touched. */
	listProjects: () => invoke<Project[]>('list_projects'),
	resolveProjectPath: (id: string) => invoke<string | null>('resolve_project_path', { id }),
	/** Add a folder to the workspace, whether or not Claude has ever run in it.
	 *  Idempotent by canonical path, so neither the picker nor the import dialog
	 *  can produce duplicates. Also indexes the folder, since nothing outside
	 *  the workspace is parsed. */
	addProject: (path: string) => invoke<Project>('add_project', { path }),
	/** Remove a folder from the workspace. Touches nothing on disk; drops this
	 *  project's rows from the index, which re-adding rebuilds. */
	removeProject: (id: string) => invoke<void>('remove_project', { id }),
	/** Folders one agent has worked in, for the import dialog. Read from its
	 *  store rather than the index — the point is to show what *isn't* indexed. */
	listImportCandidates: (agent: AgentId) =>
		invoke<ImportCandidate[]>('list_import_candidates', { agent }),
	/** The sidebar's tree — groups and the projects in them, already ordered
	 *  (F1, ADR-0025). Separate from `listProjects`, which stays flat for the tab
	 *  strip, the project route, the import dialog and search. */
	listSidebar: () => invoke<SidebarRow[]>('list_sidebar'),
	/** Write the whole sidebar structure at once. **Rejects a stale set** — if
	 *  `rows` is not exactly the sidebar's rows, each once, nothing is written and
	 *  this throws, so an arrangement computed against a tree that has since
	 *  changed cannot be applied. The caller invalidates and refetches on that
	 *  error. One call, so moving a project between groups is atomic. */
	reorderSidebar: (rows: SidebarOrder[]) => invoke<void>('reorder_sidebar', { rows }),
	/** A new empty group at the top of the sidebar. `name` defaults to
	 *  "New group", which the renderer then opens for editing. */
	createGroup: (name?: string) => invoke<SidebarRow>('create_group', { name }),
	renameGroup: (rowId: string, name: string) => invoke<void>('rename_group', { rowId, name }),
	/** Remove a group. Its projects return to the top level **in the group's own
	 *  position**, keeping the order they had inside it. Nothing is deleted. */
	removeGroup: (rowId: string) => invoke<void>('remove_group', { rowId }),
	listSessions: (projectId: string) => invoke<SessionSummary[]>('list_sessions', { projectId }),
	getSessionTail: (sessionId: string, limit?: number) =>
		invoke<SessionPage>('get_session_tail', { sessionId, limit }),
	searchSessions: (query: string, projectId?: string, limit?: number) =>
		invoke<SearchHit[]>('search_sessions', { query, projectId, limit }),
	/** The absolute path of a session's transcript file (F2), for the sidebar
	 *  row's `Copy transcript path`. Answers where the session lives whether or
	 *  not the file is still on disk — that case is one reason to ask. */
	sessionTranscriptPath: (sessionId: string) =>
		invoke<string>('session_transcript_path', { sessionId }),
	/** The sub-agents a session has running now (F23), for the shell footer. */
	listRunningSubagents: (sessionId: string) =>
		invoke<RunningSubagent[]>('list_running_subagents', { sessionId }),
	/** Pin or unpin a session (F2). A pinned session leads its project's list in
	 *  the sidebar and on the project page, where recency can no longer push it
	 *  below the fold.
	 *
	 *  Indexed sessions only: a live session with no transcript yet has no row to
	 *  keep the pin on, and is already at the top of the list by the live-first
	 *  rule. Emits `sessions:changed`, so every list refetches through the path it
	 *  already has. */
	setSessionPinned: (sessionId: string, pinned: boolean) =>
		invoke<void>('set_session_pinned', { sessionId, pinned }),
	/** Delete a session (F2, ADR-0027): its transcript to the OS trash, its rows
	 *  out of the index, then `sessions:changed`. The only write into the agent's
	 *  store that is not fork.
	 *
	 *  **Refuses while the session is running.** Stopping it is the caller's job
	 *  — `useDeleteSession` does it, for the reason `useRemoveProject` kills in
	 *  the renderer: a kill that fails has to leave the tab standing. */
	deleteSession: (sessionId: string) => invoke<void>('delete_session', { sessionId }),

	/** List one directory. `root` is the project root — only used to flag
	 *  symlinks that point out of the project. */
	listDir: (path: string, root?: string) => invoke<DirListing>('list_dir', { path, root }),
	/** Read a file for the viewer. `maxBytes` omitted uses the backend's 5MB
	 *  default; pass null to lift the cap after warning the user. */
	readFile: (path: string, maxBytes?: number | null) =>
		invoke<FileContents>('read_file', { path, maxBytes }),
	/** Write a file from the viewer's editor (F26). Atomic, follows a symlink
	 *  to its target, and keeps the original's permission bits — see
	 *  `services::files::write_file`. Rejects rather than creating a parent
	 *  directory that has gone. */
	writeFile: (path: string, contents: string) =>
		invoke<FileContents>('write_file', { path, contents }),
	/** Read an image for the viewer (F7). Rejects a file whose magic bytes
	 *  aren't a displayable format, which is the caller's cue to fall back to
	 *  the binary card. */
	readImage: (path: string, maxBytes?: number | null) =>
		invoke<ImageContents>('read_image', { path, maxBytes }),
	/** Read a PDF for the viewer (F7). Rejects anything that doesn't start
	 *  `%PDF-`, so a `.pdf` that is really a zip falls back to the binary card
	 *  instead of failing inside pdf.js. */
	readPdf: (path: string, maxBytes?: number | null) =>
		invoke<PdfContents>('read_pdf', { path, maxBytes }),
	/** Decide whether a file can be played and grant the webview permission to
	 *  fetch it (F7, ADR-0057). Rejects anything whose bytes are positively
	 *  something else — a picture, a PDF, an archive, text — which is the
	 *  binary-card fallback; an unrecognised *container* is not a rejection,
	 *  because the element's demuxer is better than ours.
	 *
	 *  Answers with the URL the element fetches from (ADR-0057) — a loopback
	 *  address naming an opaque id, never a path. */
	probeMedia: (path: string) => invoke<MediaProbe>('probe_media', { path }),
	/** Whether `sops` can be driven at all (F27). Answered from the resolved
	 *  child PATH and cached in Rust for the run — the viewer asks before it
	 *  offers Decrypt, so a missing or too-old install is a disabled control
	 *  that says why rather than a button that fails when pressed. */
	sopsStatus: () => invoke<SopsStatus>('sops_status'),
	/** Decrypt a SOPS file and hand back the plaintext (F27).
	 *
	 *  **The plaintext lives in the renderer's memory and nowhere else**: it is
	 *  never written to disk, never drafted, and never handed to a diff. `sops`
	 *  writes it to stdout, so nothing on disk holds it at any point either.
	 *  Rejects with a sentence naming which failure this was — no key of yours
	 *  opens it, no key material at all, a MAC that no longer matches — with
	 *  `sops`'s own words kept on the end. */
	sopsDecrypt: (path: string) => invoke<string>('sops_decrypt', { path }),
	/** Encrypt a buffer and write it over the SOPS file at `path` (F27,
	 *  ADR-0045).
	 *
	 *  **The recipients are the file's own**, read from the metadata of what is
	 *  being replaced rather than re-derived from `.sops.yaml`, and the result
	 *  is compared against them before anything is written — a save that would
	 *  change who can open the file is refused. Answers with the encrypted file
	 *  as written, so the cache can be corrected without a second read. */
	sopsEncrypt: (path: string, plaintext: string) =>
		invoke<FileContents>('sops_encrypt', { path, plaintext }),
	/** Classify a batch of paths for the terminal's link provider (F19), in the
	 *  order given. Never rejects: everything that isn't an openable path comes
	 *  back `missing`. */
	pathKinds: (paths: string[]) => invoke<PathKind[]>('path_kinds', { paths }),
	/** Show a path in the desktop's file manager with the file **selected**
	 *  (F7, ADR-0033). Not `openExternally`, which hands the file to the
	 *  application that owns its type; this answers where it lives. Rejects on
	 *  a path that has gone, and on a desktop with no `FileManager1` it falls
	 *  back to opening the parent folder without the selection. */
	revealInFileManager: (path: string) => invoke<void>('reveal_in_file_manager', { path }),
	/** Watch the file the viewer just opened, so an edit made while it is on
	 *  screen arrives as `file:changed` (F7). One watch at a time: this replaces
	 *  whatever was being watched, and the *directory* is what is watched, so an
	 *  atomic save survives. */
	watchFile: (path: string) => invoke<void>('watch_file', { path }),
	/** Release the watch on `path`. Named rather than bare so a cleanup that
	 *  lands after the next file's `watchFile` cannot kill the live watch —
	 *  answers whether it stopped anything. */
	unwatchFile: (path: string) => invoke<boolean>('unwatch_file', { path }),
	/** A project's canvases, newest first (F44). A project whose folder is gone
	 *  has none rather than an error. */
	listCanvases: (projectId: string) => invoke<CanvasEntry[]>('list_canvases', { projectId }),
	/** Create `canvas/<slug>.canvas`; a taken slug gets `-2`, `-3`, ... */
	createCanvas: (projectId: string, title: string) =>
		invoke<CanvasEntry>('create_canvas', { projectId, title }),
	readCanvas: (path: string) => invoke<CanvasRead>('read_canvas', { path }),
	/** Writes only if the disk still hashes to `expectedSha256`; otherwise
	 *  answers `Conflict` and leaves the disk alone. A missing file is a
	 *  conflict too, never recreated. */
	writeCanvas: (projectId: string, path: string, contents: string, expectedSha256: string | null) =>
		invoke<CanvasWriteOutcome>('write_canvas', { projectId, path, contents, expectedSha256 }),
	/** Watch the open canvas; replaces the previous one. Separate from the
	 *  viewer's `watchFile`. */
	watchCanvas: (path: string) => invoke<void>('watch_canvas', { path }),
	unwatchCanvas: (path: string) => invoke<boolean>('unwatch_canvas', { path }),
	/** The session linked to a canvas, `null` if none or it no longer exists. */
	getCanvasSession: (projectId: string, relPath: string) =>
		invoke<string | null>('get_canvas_session', { projectId, relPath }),
	setCanvasSession: (projectId: string, relPath: string, sessionId: string) =>
		invoke<void>('set_canvas_session', { projectId, relPath, sessionId }),
	listCanvasOrigins: (projectId: string) =>
		invoke<CanvasOrigin[]>('list_canvas_origins', { projectId }),
	/** The cross-agent delegations requested by this project's sessions (F50). */
	listDelegations: (projectId: string) => core<DelegationList>('delegations.list', { projectId }),
	/** Tell the backend what is on screen, so the IDE bridge can answer for it
	 *  rather than guess (F20). Fire-and-forget: a report that goes missing
	 *  leaves a stale-but-honest picture. */
	ideReportUi: (snapshot: UiSnapshot) => core<void>('ide.reportUi', snapshot),
	/** Ask every bridge to re-announce itself, as `ide:status` events. Called
	 *  once at boot: a renderer reload loses the events that got us here while
	 *  every bridge carries on (F20). */
	ideResync: () => core<void>('ide.resync'),
	/** Hand files, or a run of lines in one, to a session's agent (F20).
	 *
	 *  Rejects when the session has no bridge or Claude is not attached — this
	 *  is a gesture the human just made, so it has to fail where they can see
	 *  it rather than in a log. */
	ideMention: (sessionId: string, mentions: Mention[]) =>
		core<void>('ide.mention', { sessionId, mentions }),

	/** Forget which checkout a session was working in (F21) — the header badge's
	 *  revert. Idempotent: a session that never signalled is a no-op. */
	clearSessionWorktree: (sessionId: string) =>
		invoke<void>('clear_session_worktree', { sessionId }),

	/** Root a session's panel on a checkout the human picked (F21).
	 *
	 *  `projectPath` is what the checkout is validated against, so a path from
	 *  another repository is rejected in Rust rather than trusted from here. */
	setSessionWorktree: (sessionId: string, projectPath: string, path: string) =>
		invoke<void>('set_session_worktree', { sessionId, projectPath, path }),

	/** Repository state for the Changes tab and the tree's decorations (F13).
	 *  A project outside a repository resolves with `repoRoot: null` rather
	 *  than rejecting. */
	gitStatus: (projectPath: string) => invoke<GitStatus>('git_status', { projectPath }),
	/** One file at HEAD or in the index, for the left side of a diff. Resolves
	 *  null when the path doesn't exist at that revision — an added file has no
	 *  HEAD side, and that is a row in the list, not an error. */
	gitBlob: (path: string, rev: GitRev, maxBytes?: number | null) =>
		invoke<FileContents | null>('git_blob', { path, rev, maxBytes }),
	/** Every checkout of the repository this project sits in — the main working
	 *  tree and every linked worktree (F21). Not filtered: a locked, prunable or
	 *  missing checkout is a row with those flags set. An empty array means "not
	 *  a repository", the success `gitStatus` reports as `repoRoot: null`. */
	gitWorktrees: (projectPath: string) => invoke<GitWorktree[]>('git_worktrees', { projectPath }),
	/** One page of the commit graph, lanes already assigned in Rust (F18).
	 *  `offset` pages through a full re-walk rather than resuming a cursor, so
	 *  page 4's lanes cannot disagree with page 1's. */
	gitGraph: (projectPath: string, offset: number, limit: number) =>
		invoke<GitGraph>('git_graph', { projectPath, offset, limit }),
	/** One commit's message, parents and changed files. Resolves null when the
	 *  SHA doesn't resolve — a row clicked after a force-push is stale, not an
	 *  error worth a toast. */
	gitCommit: (projectPath: string, sha: string) =>
		invoke<GitCommitDetail | null>('git_commit', { projectPath, sha }),
	/** One file at an arbitrary commit — the left side of a commit's diff.
	 *  Separate from `gitBlob` rather than widening `GitRev` to carry a SHA. */
	gitBlobAt: (path: string, commit: string, maxBytes?: number | null) =>
		invoke<FileContents | null>('git_blob_at', { path, commit, maxBytes }),

	/** One Git-mode write through the system `git` (F35, ADR-0089). Resolves
	 *  with `ok: false` on a non-zero exit (a conflict is a state); rejects when
	 *  `git` is missing or does not finish. Re-read state after it settles. */
	gitOp: (projectPath: string, op: GitOp) => invoke<GitOpResult>('git_op', { projectPath, op }),

	/** Why each agent-proposed `git` line may not run, null where it may (F35).
	 *  The view offers `Run` only when every entry is null. */
	gitCheckProposed: (lines: string[]) => invoke<(string | null)[]>('git_check_proposed', { lines }),
	/** Runs agent-proposed `git` lines in order. All lines are validated before
	 *  the first runs; execution stops at the first one that fails, so the result
	 *  can be shorter than `lines`. */
	gitRunProposed: (projectPath: string, lines: string[]) =>
		invoke<GitOpResult[]>('git_run_proposed', { projectPath, lines }),

	/** A one-shot `claude -p` answer for a quick `✦` action (F35). Rejects for a
	 *  Codex project, on timeout (60 s) and when cancelled. */
	gitAskAgent: (projectId: string, dir: string, task: GitAgentTask) =>
		invoke<string>('git_ask_agent', { projectId, dir, task }),
	/** Ends the quick action running in `dir`. */
	gitAskCancel: (dir: string) => invoke<void>('git_ask_cancel', { dir }),

	/** Branches, remotes, tags and stashes for the Git view (F35). Empty lists
	 *  for a project outside a repository or without commits. */
	gitRefs: (projectPath: string) => invoke<GitRefs>('git_refs', { projectPath }),
	/** Merge / rebase / cherry-pick / revert in progress and the conflicted
	 *  files (F35). `op: 'none'` outside a repository. */
	gitRepoState: (projectPath: string) => invoke<GitRepoState>('git_repo_state', { projectPath }),
	/** One file's unified diff (absolute `path`), working tree against the index
	 *  or, with `staged`, the index against HEAD. Empty string when unchanged. */
	gitFilePatch: (projectPath: string, path: string, staged: boolean) =>
		invoke<string>('git_file_patch', { projectPath, path, staged }),

	/** Whether this project can show pull requests, and if not, why (F31,
	 *  ADR-0077). **Never rejects**: a missing `gh`, no login or no `origin` is a
	 *  `state`. `refresh` re-probes `gh` and forgets the cached login — the
	 *  panel's refresh button after the user installs or signs in. */
	ghStatus: (projectPath: string, refresh?: boolean) =>
		invoke<GhStatus>('gh_status', { projectPath, refresh }),
	/** The newest 50 pull requests of `origin` in a state. A network read through
	 *  the user's `gh`; rejects `Unauthenticated` / `Remote` / `NotFound`. */
	ghPrList: (projectPath: string, state: PrStateFilter) =>
		invoke<PrSummary[]>('gh_pr_list', { projectPath, state }),
	/** One pull request in full, with the merge base its diff is taken against. */
	ghPrDetail: (projectPath: string, number: number) =>
		invoke<PrDetail>('gh_pr_detail', { projectPath, number }),
	/** The changed files of a pull request and the lines each can be commented
	 *  on. Paths are relative to the repository root. */
	ghPrFiles: (projectPath: string, number: number) =>
		invoke<PrFiles>('gh_pr_files', { projectPath, number }),
	/** The inline review comments already on a pull request. */
	ghPrComments: (projectPath: string, number: number) =>
		invoke<PrComment[]>('gh_pr_comments', { projectPath, number }),
	/** Publish a review. **The one write the app makes to GitHub** (ADR-0077):
	 *  call it only after the user confirmed, and never retry it — a second call
	 *  is a second review. Rejects `InvalidInput` for a review GitHub would
	 *  refuse and `Remote` with GitHub's own sentence for a 422. */
	ghPrSubmitReview: (projectPath: string, number: number, review: ReviewSubmission) =>
		invoke<SubmittedReview>('gh_pr_submit_review', { projectPath, number, review }),
	/** What checking a pull request out would do: where the worktree would go,
	 *  whether `pr/<n>` is taken, whether the head is a fork's. Writes nothing. */
	ghPrCheckoutPlan: (projectPath: string, number: number) =>
		invoke<PrCheckoutPlan>('gh_pr_checkout_plan', { projectPath, number }),
	/** Fetch a pull request's head and add a **new** linked worktree for it
	 *  (ADR-0079): `pr/<n>`, or detached. Never touches an existing checkout, its
	 *  index or HEAD. Call it only after the user confirmed. Resolves the existing
	 *  worktree untouched when there is one; rejects `InvalidInput` when `pr/<n>`
	 *  sits at another commit and `detached` is false, `Remote` for a fetch
	 *  failure, `NotFound` without `git`. */
	ghPrCheckout: (projectPath: string, number: number, headOid: string, detached: boolean) =>
		invoke<GitWorktree>('gh_pr_checkout', { projectPath, number, headOid, detached }),
	/** One file at one commit of a pull request (a full 40-hex `sha`): the clone's
	 *  copy when it has the commit, GitHub's when it does not. Resolves null when
	 *  the file is not there — an added file has no merge-base side. */
	ghPrBlob: (projectPath: string, relPath: string, sha: string, maxBytes?: number | null) =>
		invoke<FileContents | null>('gh_pr_blob', { projectPath, relPath, sha, maxBytes }),

	/** One setting Rust reads, or null when it has never been set (F11).
	 *  Preferences only this side reads live in `prefsStore`, not here. */
	getSetting: (key: SettingKey) => invoke<string | null>('get_setting', { key }),
	/** Write one setting. **`null` deletes it**, which is not the same as an
	 *  empty string: unset is what sends the binary lookup back to its probe. */
	setSetting: (key: SettingKey, value: string | null) =>
		invoke<void>('set_setting', { key, value }),
	/** Look for an update on the channel the setting names (F14, ADR-0064).
	 *  Never called outside Tauri — `useUpdater` consults the fixture there. */
	checkUpdate: () => invoke<UpdateCheck>('check_update'),
	/** Where an agent's binary is and what version it reports, **honouring the
	 *  override** — so this and the spawn path can never name different binaries
	 *  (F11, F30). */
	checkAgentCli: (agent: AgentId) => invoke<ClaudeCliStatus>('check_agent_cli', { agent }),
	/** Probe one path as if it were the override, without saving it — what the
	 *  settings page's override field validates with on blur. No fallback to the
	 *  probe, so a typo comes back `installed: false` instead of showing a tick
	 *  beside a path that does not work. */
	validateAgentBinary: (agent: AgentId, path: string) =>
		invoke<ClaudeCliStatus>('validate_agent_binary', { agent, path }),
	/** The latest known rate-limit windows per profile. */
	getUsage: () => invoke<ProviderUsage[]>('get_usage'),
	openCodeGoKeySource: () => invoke<GoKeyUpdate>('open_code_go_key_source'),
	setOpenCodeGoKey: (key: string | null) => invoke<GoKeyUpdate>('set_open_code_go_key', { key }),
	/** The taskbar widget's layout (Windows); the defaults when never saved. */
	getTaskbarWidgetConfig: () => invoke<TaskbarWidgetConfig>('get_taskbar_widget_config'),
	/** Save it and redraw the running widget. Rust brings values into range. */
	setTaskbarWidgetConfig: (config: TaskbarWidgetConfig) =>
		invoke<void>('set_taskbar_widget_config', { config }),
	sessionUsage: (sessionId: string) => invoke<SessionUsage | null>('session_usage', { sessionId }),
	sessionPlan: (sessionId: string) => invoke<PlanItem[] | null>('session_plan', { sessionId }),
	/** Every Claude profile, default first (F25). */
	listProfiles: () => invoke<Profile[]>('list_profiles'),
	/** Create one, making its config directory if it is missing and leaving it
	 *  **empty** — the CLI populates it on first run and asks the user to log in,
	 *  which is the only place authentication happens. */
	createProfile: (input: ProfileInput) => invoke<Profile>('create_profile', { input }),
	renameProfile: (id: string, name: string) => invoke<Profile>('rename_profile', { id, name }),
	/** Promote a profile to its agent's default, demoting the previous one.
	 *  **Applies to new sessions**: the config directory is read at spawn. */
	/** Make a profile the app default (F30): its agent's default, and its
	 *  agent the one a project with no profile runs. */
	setAppDefaultProfile: (id: string) => invoke<Profile>('set_app_default_profile', { id }),
	setDefaultProfile: (id: string) => invoke<Profile>('set_default_profile', { id }),
	/** Delete one. Removes the row and **nothing on disk** — the credentials and
	 *  transcripts under its directory stay — and refuses while it is the
	 *  default. */
	deleteProfile: (id: string) => invoke<void>('delete_profile', { id }),
	/** Point a project at a profile, or clear it with `null` so the project falls
	 *  back to the agent's default (F25 slice 3).
	 *
	 *  **Applies to new sessions**: the config directory is read at spawn, so
	 *  nothing running changes — and a session that already has a transcript keeps
	 *  resuming under the profile that holds it, whatever this says. */
	setProjectProfile: (projectId: string, profileId: string | null) =>
		invoke<void>('set_project_profile', { projectId, profileId }),
	/** Where to put a profile called `name`, for the create form to pre-fill.
	 *  A command because the answer starts at `$HOME`, which the renderer has no
	 *  honest way to know. */
	suggestProfileDir: (name: string) => invoke<string>('suggest_profile_dir', { name }),
	/** A project's routines, oldest first (F22). */
	listRoutines: (projectId: string) => invoke<Routine[]>('list_routines', { projectId }),
	/** Create one. Rejects a cron expression that cannot be parsed, so a
	 *  schedule that could never fire cannot be saved. */
	createRoutine: (input: RoutineInput) => invoke<Routine>('create_routine', { input }),
	updateRoutine: (id: string, input: RoutineInput) =>
		invoke<Routine>('update_routine', { id, input }),
	/** Delete one. **Leaves a running session alone** — killing an agent is
	 *  never a side effect of editing a schedule. */
	deleteRoutine: (id: string) => invoke<void>('delete_routine', { id }),
	/** Stop, or resume, future fires. Never touches a live session. */
	setRoutineEnabled: (id: string, enabled: boolean) =>
		invoke<void>('set_routine_enabled', { id, enabled }),
	/** Fire now, through the runner's own path — the overlap skip and the
	 *  concurrency cap included. **Always answers**: `started` with the session
	 *  id, or why nothing started. */
	runRoutineNow: (id: string) => invoke<RunNowResult>('run_routine_now', { id }),
	/** The fires the runner decided on that nothing has started yet (F22,
	 *  ADR-0030). Asked for once on mount: `routine:fire` reaches whoever is
	 *  listening when it is emitted, and the launch tick — which is what catches
	 *  up a fire missed while the app was closed — runs before this window has
	 *  registered a single listener. */
	routinePendingFires: () => invoke<RoutineFireEvent[]>('routine_pending_fires'),
	/** The session id to open for a "new session" in this project — a fresh
	 *  uuid, or a live one that has never been messaged. See ADR-0008.
	 *  `fresh` skips that reuse for a caller bringing a first message (ADR-0078). */
	resolveDelegation: (id: string, approve: boolean) =>
		core<AgentSessionStartEvent | null>('delegations.resolve', { id, approve }),
	startSession: (projectId: string, agent?: AgentId, fresh?: boolean) =>
		core<string>('session.start', { projectId, agent, fresh }),
	/** "Continue with…" (F53, ADR-0150): a new session for `agent`, started
	 *  from a summary of this one's transcript. The source is left untouched. */
	handoffSession: (projectId: string, sessionId: string, agent: AgentId) =>
		core<HandoffResult>('session.handoff', { projectId, sessionId, agent }),
	handoffOrigin: (sessionId: string) =>
		core<HandoffOrigin | null>('session.handoffOrigin', { sessionId }),
	terminalSpawn: (opts: SpawnOpts) => core<Spawned>('terminal.spawn', opts),
	terminalWrite: async (id: TerminalId, data: string) =>
		coreClient().write(await terminalSlot(id), new TextEncoder().encode(data)),
	terminalKill: (id: TerminalId) => core<void>('terminal.kill', { id }),
	terminalList: () => core<TerminalStatusDto[]>('terminal.list'),
	terminalSuspended: () => core<SuspendedSession[]>('terminal.suspended'),
	/** The core forgets every suspended session not in `sessionIds` (ADR-0130). */
	terminalRetainSuspended: (sessionIds: string[]) =>
		core<void>('terminal.retainSuspended', { sessionIds }),
	/** Open a shell in a project's footer (F23). A separate command from
	 *  `terminalSpawn` because a shell runs no transcript probe, stands up no
	 *  IDE bridge and no tool server, and starts no routine. */
	shellSpawn: (opts: ShellSpawnOpts) =>
		core<{ id: TerminalId }>('shell.spawn', opts).then((s) => s.id),
	// ── Servers (F45) ──
	listServers: () => core<ServerBook>('server.list'),
	saveServer: (input: ServerInput) => core<Server>('server.save', { input }),
	deleteServer: (id: string) => core<void>('server.delete', { id }),
	createServerFolder: (name: string, projectId?: string) =>
		invoke<ServerFolder>('create_server_folder', { name, projectId }),
	fixServerFile: (projectId: string, relPath: string) =>
		invoke<void>('fix_server_file', { projectId, relPath }),
	renameServerFolder: (id: string, name: string) =>
		invoke<void>('rename_server_folder', { id, name }),
	deleteServerFolder: (id: string) => invoke<void>('delete_server_folder', { id }),
	sshConfigHosts: () => invoke<SshConfigHost[]>('ssh_config_hosts'),
	vaultStatus: () => core<VaultStatus>('vault.status'),
	vaultUnlock: (password: string) => core<VaultStatus>('vault.unlock', { password }),
	vaultLock: () => core<VaultStatus>('vault.lock'),
	vaultSetMasterPassword: (password: string | null) =>
		core<VaultStatus>('vault.setMasterPassword', { password }),
	/** Open a shell tab on a server. An unknown host key rejects with
	 *  `{ kind: 'HostKey', message: fingerprint }`; call again with it once the
	 *  human has confirmed. */
	serverOpenShell: (
		serverId: string,
		clientKey: string,
		cols: number,
		rows: number,
		acceptFingerprint?: string,
	) =>
		core<{ id: TerminalId }>('server.openShell', {
			serverId,
			clientKey,
			cols,
			rows,
			acceptFingerprint,
		}).then((s) => s.id),
	serverDisconnect: (serverId: string) => core<void>('server.disconnect', { serverId }),
	/** End a persistent tab's tmux session: the human closed the tab (F49). */
	serverEndTab: (serverId: string, clientKey: string) =>
		core<void>('server.endTab', { serverId, clientKey }),
	/** Lend an SSH terminal to an agent session (F46). */
	agentLinkTerminal: (terminalId: TerminalId, sessionId: string, mode: LinkMode) =>
		core<void>('agentTerminal.link', { terminalId, sessionId, mode }),
	agentUnlinkTerminal: (terminalId: TerminalId) =>
		core<void>('agentTerminal.unlink', { terminalId }),
	/** Answer an agent command waiting for confirmation (ADR-0110). A `command`
	 *  runs the edited line instead. */
	agentTerminalAnswer: (id: string, run: boolean, command?: string) =>
		core<void>('agentTerminal.answer', { id, run, command }),
	// ── Tunnels (F48) ──
	listTunnels: (serverId: string) => core<Tunnel[]>('tunnel.list', { serverId }),
	saveTunnel: (tunnel: Tunnel) => core<Tunnel>('tunnel.save', { tunnel }),
	deleteTunnel: (id: string) => core<void>('tunnel.delete', { id }),
	tunnelStart: (id: string) => core<void>('tunnel.start', { id }),
	tunnelStop: (id: string) => core<void>('tunnel.stop', { id }),
	// ── SFTP (F47) ──
	sftpList: (serverId: string, path: string) =>
		core<RemoteListing>('sftp.list', { serverId, path }),
	sftpDownload: (serverId: string, remote: string, local: string) =>
		core<void>('sftp.download', { serverId, remote, local }),
	sftpUpload: (serverId: string, local: string, remoteDir: string) =>
		core<string>('sftp.upload', { serverId, local, remoteDir }),
	sftpMkdir: (serverId: string, path: string) => core<void>('sftp.mkdir', { serverId, path }),
	sftpRename: (serverId: string, from: string, to: string) =>
		core<void>('sftp.rename', { serverId, from, to }),
	sftpRemove: (serverId: string, path: string, isDir: boolean) =>
		core<void>('sftp.remove', { serverId, path, isDir }),
	/** The project a server's agent sessions run in, created on first use (F46). */
	serverAgentProject: (serverId: string) => invoke<Project>('server_agent_project', { serverId }),
	/** Kill every shell in one project's footer (ADR-0032). Called by
	 *  `Remove project` and by nothing about a session — closing one says
	 *  nothing about the shells under it. The agent is killed by `terminalKill`
	 *  as it always was. */
	shellKillForProject: (projectId: string) => core<void>('shell.killForProject', { projectId }),
	/** The basename of the shell `shellSpawn` runs, which is what labels every
	 *  chip (F23 as amended by F24). One value per app, asked once at boot. */
	shellName: () => invoke<string>('shell_name'),
	appQuitConfirmed: () => invoke<void>('app_quit_confirmed'),
	/** Quit and leave qursor-core running with its sessions (Windows). */
	appQuitKeep: () => invoke<void>('app_quit_keep'),
	/** Suspend every Claude session, then stop qursor-core with the rest, for
	 *  the updater's relaunch, which no quit guard sees. Ask `RestartConfirm`'s
	 *  question first. Resolves once the sessions are saved for the next launch. */
	coreSuspendAll: () => invoke<{ suspended: number; notSuspended: number }>('core_suspend_all'),
	/** After `coreSuspendAll`, when the update does not install: the app takes a
	 *  core again, with the suspended sessions in it, and a restart can retry. */
	coreResumeAfterFailedUpdate: () => invoke<void>('core_resume_after_failed_update'),
	/** One sentence if the other Qursor IDE's core is running (the dev build
	 *  beside the installed one, issue #11), `null` otherwise. Answered once per
	 *  app run, so a reloaded renderer is not told again. */
	siblingCoreNotice: () => invoke<string | null>('sibling_core_notice'),
	/** One sentence if this renderer is running because the last one crashed and
	 *  was reloaded under the reader (F7, ADR-0059), and `null` otherwise — which
	 *  is what almost every boot gets. Asked once on mount; the backend clears it
	 *  as it answers, so asking again is safe and says nothing. */
	webviewCrashNotice: () => invoke<string | null>('webview_crash_notice'),

	// ── Project Intelligence (F33, ADR-0084) ──
	// Off until the `projectIntelligence` setting is `on`. Every command below
	// rejects with an `Intelligence` error whose code is `disabled` until then,
	// except `getIntelligenceStatus` and `cancelAnalysis`. Nothing here writes a
	// project file: `prepare*` return text and a diff for the viewer, and
	// `record*` verify the person's Save on disk.

	/** The switch and, while it is on, whether the provider can run. Starts
	 *  nothing while off. */
	getIntelligenceStatus: () => invoke<IntelligenceStatus>('get_intelligence_status'),
	/** What an analysis would read and send, with each signal's redacted excerpt
	 *  so it can be excluded. Starts nothing. */
	previewAnalysis: (projectId: string, sessionLimit?: number) =>
		invoke<AnalysisPreview>('preview_analysis', { projectId, sessionLimit }),
	/** Begin an analysis. Progress and the end arrive as `intelligence:*` events.
	 *  `consentRemote: false` runs offline: signals only, nothing started. */
	startAnalysis: (request: AnalysisRequest) => invoke<StartedRun>('start_analysis', { request }),
	/** Stop a run and its process. Idempotent; allowed while off. */
	cancelAnalysis: (runId: string) => invoke<void>('cancel_analysis', { runId }),
	getIntelligenceRun: (runId: string) =>
		invoke<IntelligenceRunDetail>('get_intelligence_run', { runId }),
	/** The project's most recent run with its signals, or null if it never ran. */
	latestIntelligenceRun: (projectId: string) =>
		invoke<IntelligenceRunDetail | null>('latest_intelligence_run', { projectId }),
	/** Every candidate of the project, any status, with evidence and timeline. */
	listImprovements: (projectId: string) =>
		invoke<ImprovementCandidate[]>('list_improvements', { projectId }),
	dismissImprovement: (candidateId: string, reason?: string) =>
		invoke<ImprovementCandidate>('dismiss_improvement', { candidateId, reason }),
	/** Flag (or unflag) a candidate to come back to: the whole of acting on a
	 *  test or script suggestion, which are consult-only. */
	markFollowUp: (candidateId: string, followUp: boolean, note?: string) =>
		invoke<ImprovementCandidate>('mark_follow_up', { candidateId, followUp, note }),
	/** The patch for an `instruction` candidate. Writes nothing.
	 *  `allowDuplicate` asks for it even when the file already says it. */
	prepareInstructionChange: (candidateId: string, allowDuplicate?: boolean) =>
		invoke<PreparedChange>('prepare_instruction_change', { candidateId, allowDuplicate }),
	/** After the person saved the prepared change with the viewer's Save: verify
	 *  it on disk, then mark the candidate `implemented`. */
	recordImplementation: (candidateId: string, targetPath: string, expectedHash: string) =>
		invoke<ImprovementCandidate>('record_implementation', {
			candidateId,
			targetPath,
			expectedHash,
		}),
	/** A person's verification. The candidate keeps its status. */
	recordVerification: (input: VerificationInput) =>
		invoke<ImprovementCandidate>('record_verification', { input }),
	markRetained: (candidateId: string, reason?: string) =>
		invoke<ImprovementCandidate>('mark_retained', { candidateId, reason }),
	/** The inverse patch, or `status: "conflict"` with manual instructions when
	 *  the file is no longer as the Save left it. Writes nothing. */
	prepareRevert: (candidateId: string) => invoke<PreparedChange>('prepare_revert', { candidateId }),
	/** After the person saved the revert: verify the instruction is gone, then
	 *  mark the candidate `reverted`. */
	recordRevert: (candidateId: string, targetPath: string, expectedHash: string) =>
		invoke<ImprovementCandidate>('record_revert', { candidateId, targetPath, expectedHash }),
};

/**
 * Open a path with the OS default application. The plugin is imported lazily so
 * browser-only dev (and Playwright) never load it — there it's a no-op rather
 * than a rejected invoke.
 */
export async function openExternally(path: string): Promise<void> {
	if (!isTauri()) {
		// Recorded so a smoke test can assert what a control tried to open (F31).
		recordMockCall('openExternally', { path });
		return;
	}
	// plugin-shell 2.3.x calls this `open`; the capability grant is
	// `shell:allow-open` in capabilities/default.json.
	const { open } = await import('@tauri-apps/plugin-shell');
	await open(path);
}

/**
 * The user's home directory, for expanding `~` in a terminal link (F19).
 *
 * Lazily imported for the same reason as `openExternally`, and **null in
 * browser-only mode rather than a guess**: there is no home directory there, so
 * a `~/` path simply isn't a link, which is the honest answer and keeps the
 * mock layer from inventing a filesystem.
 *
 * Resolved once and cached — it cannot change while the app is running, and the
 * caller is a mouse-move handler.
 */
let homeDirCache: Promise<string | null> | undefined;

export function homeDir(): Promise<string | null> {
	homeDirCache ??= (async () => {
		if (!isTauri()) return null;
		// `core:default` carries `core:path:default`, which is what allows this.
		const { homeDir: resolve } = await import('@tauri-apps/api/path');
		// A home directory we can't resolve is one `~` doesn't expand against —
		// no worse than browser-only mode, and not worth a toast.
		return resolve().catch(() => null);
	})();
	return homeDirCache;
}

/**
 * Put text on the system clipboard.
 *
 * **Not `navigator.clipboard.writeText`.** It used to work in this webview and
 * stopped: WebKitGTK 2.52 rejects the async clipboard write with
 * `NotAllowedError: The request is not allowed by the user agent or the
 * platform in the current context`, even straight out of a click handler, so
 * every copy button in the app was one unhandled rejection with nothing on the
 * clipboard. Verified on this machine by clicking Copy SHA in the graph's
 * commit pane (F24).
 *
 * So text takes the same road images already take (F7): the clipboard plugin,
 * which talks to GTK from Rust and cannot be turned down by the webview.
 * `clipboard-manager:allow-write-text` in `capabilities/default.json` is what
 * permits it.
 *
 * Throws on failure, so a button can say so instead of showing a tick for
 * something that didn't happen.
 */
export async function copyText(text: string): Promise<void> {
	if (!isTauri()) {
		// Browser-only dev and Playwright: the web API is all there is, and in a
		// Chromium test lane it works.
		await navigator.clipboard.writeText(text);
		return;
	}
	const { writeText } = await import('@tauri-apps/plugin-clipboard-manager');
	await writeText(text);
}

/**
 * Put an image on the system clipboard (F7).
 *
 * **Not `navigator.clipboard.write`.** WebKitGTK doesn't implement
 * `ClipboardItem`, so the web API rejects and nothing reaches the clipboard.
 * Verified on this machine: after a web-API copy, `xclip -t TARGETS` still
 * offered text only. Its `writeText` is no way out either — see `copyText`
 * above, which had to come here too.
 *
 * Raw RGBA rather than the PNG bytes we already hold, because `Image.new` is
 * the one constructor that needs no decoding: `fromBytes`/`fromPath` would
 * make Tauri decode, which needs its `image-png` feature and still wouldn't
 * cover jpeg or webp. The caller has a decoded canvas anyway.
 *
 * Throws on failure, so the button can say so instead of showing a tick for
 * something that didn't happen.
 *
 * Not exported: `copyImageElement` and `copyImageFile` below are the two doors
 * onto it, and both own the decoding this expects to have been done already.
 */
async function copyImageToClipboard(
	rgba: Uint8Array,
	width: number,
	height: number,
): Promise<void> {
	if (!isTauri()) {
		// Browser-only dev and Playwright: the web API is all there is, and in a
		// Chromium test lane it works.
		const canvas = new OffscreenCanvas(width, height);
		const ctx = canvas.getContext('2d');
		if (!ctx) throw new Error('no 2d context');
		ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), width, height), 0, 0);
		const blob = await canvas.convertToBlob({ type: 'image/png' });
		await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
		return;
	}
	const [{ writeImage }, { Image }] = await Promise.all([
		import('@tauri-apps/plugin-clipboard-manager'),
		import('@tauri-apps/api/image'),
	]);
	await writeImage(await Image.new(rgba, width, height));
}

/**
 * Copy a decoded `<img>` to the clipboard through the canvas that turns it into
 * RGBA. The canvas is what makes jpeg, gif and webp behave exactly like png,
 * and it is why nothing has to decode images in Rust. Animation is lost, which
 * a still copy loses anyway.
 *
 * Throws on failure, so callers can say so rather than showing a tick for
 * something that didn't happen.
 */
export async function copyImageElement(img: HTMLImageElement): Promise<void> {
	const canvas = document.createElement('canvas');
	canvas.width = img.naturalWidth;
	canvas.height = img.naturalHeight;
	const ctx = canvas.getContext('2d');
	if (!ctx) throw new Error('no 2d context');
	ctx.drawImage(img, 0, 0);
	const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
	await copyImageToClipboard(new Uint8Array(data), canvas.width, canvas.height);
}

/**
 * Copy an image *file* to the clipboard, for the file tree's context menu
 * (F12) — where there is no `<img>` on screen to copy from, unlike the viewer.
 *
 * Reads through `read_image` (base64 + a mime sniffed from the magic bytes,
 * F7) and decodes it in a detached element, so the two copy paths converge on
 * `copyImageElement` rather than growing a second canvas dance.
 */
export async function copyImageFile(path: string): Promise<void> {
	const image = await cmd.readImage(path);
	const img = new Image();
	img.src = `data:${image.mime};base64,${image.base64}`;
	await img.decode();
	await copyImageElement(img);
}

/**
 * Ask the OS for a folder. Resolves null when the picker is cancelled — which
 * is a normal outcome, not an error.
 *
 * `title` is what the dialog is called: "Add project" (F1) is the default, and a
 * profile's config directory (F25) is the second caller. The browser lane
 * ignores it — one `folderPick` fixture answers both, because a spec drives one
 * picker at a time.
 *
 * Lazily imported for the same reason as `openExternally`: browser-only dev and
 * Playwright have no plugin host, so a top-level import would reject rather
 * than no-op. There the fixture's `folderPick` stands in, since a native dialog
 * is otherwise unreachable from a test.
 */
/** A file to upload (F47). */
export async function pickFile(title: string): Promise<string | null> {
	if (!isTauri()) {
		recordMockCall('dialog.open');
		return testFixture()?.filePick ?? null;
	}
	const { open } = await import('@tauri-apps/plugin-dialog');
	const picked = await open({ directory: false, multiple: false, title });
	return typeof picked === 'string' ? picked : null;
}

/** Where to save a download (F47). */
export async function pickSavePath(title: string, defaultPath: string): Promise<string | null> {
	if (!isTauri()) {
		recordMockCall('dialog.save');
		return testFixture()?.savePick ?? null;
	}
	const { save } = await import('@tauri-apps/plugin-dialog');
	return (await save({ title, defaultPath })) ?? null;
}

export async function pickFolder(title = 'Add project folder'): Promise<string | null> {
	if (!isTauri()) {
		recordMockCall('dialog.open');
		return testFixture()?.folderPick ?? null;
	}
	// plugin-dialog 2.7.x; the capability grant is `dialog:default`.
	const { open } = await import('@tauri-apps/plugin-dialog');
	const picked = await open({ directory: true, multiple: false, title });
	// `multiple: false` narrows it to one path, but the union still admits an
	// array — cancelling gives null either way.
	return typeof picked === 'string' ? picked : null;
}

/**
 * Browser-only stand-in for the updater's `ready` state (F14).
 *
 * Returns the fixture's staged version, or null when there's nothing to
 * announce. Inside Tauri this is never consulted — the plugin is.
 */
export function mockStagedUpdate(): string | null {
	return testFixture()?.updateReady ?? null;
}

export function mockFoundUpdate(): {
	version: string;
	checkMs?: number;
	downloadMs?: number;
} | null {
	return testFixture()?.updateFound ?? null;
}

export function mockUpdateFailure(): { message: string; version?: string } | null {
	return testFixture()?.updateFails ?? null;
}

/** Record a call the mock bridge can't perform, so tests can assert it was
 *  attempted. `relaunch()` and, since F31, `openExternally()`. */
export function recordMockCall(name: string, args?: Record<string, unknown>): void {
	if (typeof window === 'undefined' || !testFixture()) return;
	window.__FACTORAI_TEST_CALLS__ ??= [];
	window.__FACTORAI_TEST_CALLS__.push(args ? { name, args } : { name });
}

export const events = {
	onIndexerProgress: (cb: (p: IndexerProgressEvent) => void) =>
		listen<IndexerProgressEvent>('indexer:progress', cb),
	onSessionsChanged: (cb: (p: SessionsChangedEvent) => void) =>
		listen<SessionsChangedEvent>('sessions:changed', cb),
	onTerminalStatus: (cb: (p: TerminalStatusEvent) => void) => onCore('terminalStatus', cb),
	onTerminalExit: (cb: (p: TerminalExitEvent) => void) => onCore('terminalExit', cb),
	/** An agent started or finished a command in a lent SSH terminal (F46). */
	onAgentTerminalRun: (cb: (p: AgentRunEvent) => void) => onCore('agentTerminalRun', cb),
	/** An agent command waits for the human's yes or no (ADR-0110). */
	onAgentTerminalConfirm: (cb: (p: ConfirmEvent) => void) => onCore('agentTerminalConfirm', cb),
	/** The core's socket came up, first or again. Heard ahead of every event on
	 *  it, so ahead of the confirmations and delegations the core announces again
	 *  to a renderer that joins: a list of them starts over here. */
	onCoreConnected: async (cb: () => void): Promise<UnlistenFn> => {
		const client = coreClient();
		let state = client.status().state;
		return client.onStatus((s) => {
			if (s.state === 'connected' && state !== 'connected') cb();
			state = s.state;
		});
	},
	onQuitRequested: (cb: (p: QuitRequestedEvent) => void) =>
		listen<QuitRequestedEvent>('app:quit-requested', cb),
	/** The window came to the front. Tauri's own event, not ours — it is what
	 *  `visibilitychange` cannot tell us in a desktop shell, where a window
	 *  behind another application is still `visible` (PERF-11, `lib/queryFocus`). */
	onWindowFocus: (cb: () => void) => listen<unknown>('tauri://focus', cb),
	/** The window went behind something. */
	onWindowBlur: (cb: () => void) => listen<unknown>('tauri://blur', cb),
	/** The agent asked to show a file, through the IDE bridge (F20). */
	onIdeOpenFile: (cb: (p: IdeOpenFileEvent) => void) => onCore('ideOpenFile', cb),
	/** Claude attached to, or let go of, a session's bridge (F20). */
	onIdeStatus: (cb: (p: IdeStatusEvent) => void) => onCore('ideStatus', cb),
	/** The agent is working in this checkout (F21) — either it said so through
	 *  `setWorktree`, or it opened a file in one. */
	onSessionWorktree: (cb: (p: SessionWorktreeEvent) => void) => onCore('sessionWorktree', cb),
	/** A routine came due and the runner wants a session started (F22). Every
	 *  row is already written when this arrives, so the renderer is rendering a
	 *  fact rather than racing one. */
	onRoutineFire: (cb: (p: RoutineFireEvent) => void) =>
		listen<RoutineFireEvent>('routine:fire', cb),
	/** An agent called `startSession` over MCP: open that session in the sidebar,
	 *  headless. Only emitted from a live session, so there is nothing to drain. */
	onAgentSessionStart: (cb: (p: AgentSessionStartEvent) => void) => onCore('agentSessionStart', cb),
	/** A delegation in this project changed state or activity (F50). Project
	 *  only; re-read the list. */
	onDelegationsChanged: (cb: (p: { projectId: string }) => void) =>
		onCore('delegationsChanged', cb),
	/** The file the viewer has open changed on disk (F7). Carries the path; the
	 *  renderer re-reads it through the same commands a reopen uses. */
	onFileChanged: (cb: (p: FileChangedEvent) => void) =>
		listen<FileChangedEvent>('file:changed', cb),
	/** The open canvas changed on disk (F44). Path only; re-read it. */
	onCanvasChanged: (cb: (p: CanvasChangedEvent) => void) =>
		listen<CanvasChangedEvent>('canvas:changed', cb),
	/** A project's routine list changed (F22 slice 3). Emitted by every write,
	 *  which is what makes a schedule an agent wrote over the IDE bridge appear
	 *  in a Routines tab that is already open. */
	onRoutinesChanged: async (cb: (p: RoutinesChangedEvent) => void) => {
		// Two writers: the app from its own commands, the core when an agent
		// schedules one over the bridge the core hosts. The browser lane has one
		// emitter, the mock, which both halves would hear.
		const fromApp = await listen<RoutinesChangedEvent>('routines:changed', cb);
		if (!isTauri()) return fromApp;
		const fromCore = await onCore('routinesChanged', cb);
		return () => {
			fromApp();
			fromCore();
		};
	},
	/** The profile list changed (F25). Emitted by every write, and the reason
	 *  Rust emits at all is its own listener: the indexer re-reads profiles off
	 *  this. The renderer's own mutations invalidate optimistically already. */
	onProfilesChanged: (cb: (p: ProfilesChangedEvent) => void) =>
		listen<ProfilesChangedEvent>('profiles:changed', cb),
	/** Files dragged over, or dropped on, the window: Tauri's native drag-drop,
	 *  the only kind that works here (ADR-0016). Positions are physical pixels.
	 *  In the browser lane `__FACTORAI_EMIT__('drag-drop', …)` stands in for it. */
	onDragDrop: (cb: (p: DragDropEvent) => void): Promise<UnlistenFn> =>
		isTauri()
			? getCurrentWebview().onDragDropEvent((e) => cb(e.payload))
			: mockListen<DragDropEvent>('drag-drop', cb),
	/** The usage snapshot changed; the payload is the whole list. */
	onUsageChanged: (cb: (p: ProviderUsage[]) => void) =>
		listen<ProviderUsage[]>('usage:changed', cb),
	/** A click on the taskbar widget asked for the usage details. */
	onUsageOpenDetails: (cb: () => void) => listen<null>('usage:open-details', () => cb()),
	/** A session took its agent's id (F30, ADR-0062). */
	onSessionAdopted: (cb: (p: SessionAdoptedEvent) => void) => onCore('sessionAdopted', cb),
	/** An analysis moved to its next phase (F33). Arrives before `startAnalysis`
	 *  resolves can; match on `projectId` as well as `runId`. */
	onIntelligenceProgress: (cb: (p: IntelligenceProgressEvent) => void) =>
		listen<IntelligenceProgressEvent>('intelligence:progress', cb),
	/** An analysis ended, once per run, after its row is final (F33). */
	onIntelligenceRunFinished: (cb: (p: IntelligenceRunFinishedEvent) => void) =>
		listen<IntelligenceRunFinishedEvent>('intelligence:run-finished', cb),
	/** A project's candidates or timeline changed: refetch `listImprovements` (F33). */
	onIntelligenceChanged: (cb: (p: IntelligenceChangedEvent) => void) =>
		listen<IntelligenceChangedEvent>('intelligence:changed', cb),
};

// ── Mocks for browser-only dev (pnpm vite:dev without tauri) ───────────────
// Lightweight stand-ins so the renderer can boot without Rust. See
// specs/annex-A-cli-agent-patterns.md § A.7.
//
// Tests inject richer data via `window.__FACTORAI_TEST__` (set in
// tests/smoke/fixtures.ts before the page navigates). Hand-rolling
// fixtures avoids dragging msw/server mocks into the renderer.

/**
 * A stable, uuid-shaped id for a mocked project.
 *
 * Derived from the path rather than random so a fixture can predict it and a
 * re-run of the same test produces the same URLs. The real command mints a
 * genuine v4 — nothing in the renderer may depend on the id's *content*, only
 * on its stability, which is exactly what this preserves.
 */
/**
 * The fixture's sidebar, synthesised from `projects` when it has none.
 *
 * This is what lets every fixture written before groups existed keep working: a
 * flat list of projects *is* a sidebar of top-level project rows, and deriving
 * it here beats editing forty fixtures. Row ids are derived from the project id
 * so they are stable across calls — a fresh id each time would break `reorder`.
 */
function mockSidebar(fx: TestFixture | undefined): SidebarRow[] {
	if (fx?.sidebar) return fx.sidebar;
	return (fx?.projects ?? []).map((project) => ({
		kind: 'project' as const,
		rowId: `row-${project.id}`,
		project,
	}));
}

function mockUuid(seed: string): string {
	let h = 0x811c9dc5;
	for (let i = 0; i < seed.length; i++) {
		h = Math.imul(h ^ seed.charCodeAt(i), 0x01000193) >>> 0;
	}
	const hex = h.toString(16).padStart(8, '0');
	return `${hex}-0000-4000-8000-${hex}00000000`.slice(0, 36);
}

interface TestFixture {
	projects?: Project[];
	/** The sidebar's tree (F1, ADR-0025). **Optional, and usually omitted**: when
	 *  a fixture declares only `projects`, the mock synthesises one top-level
	 *  project row per project in that array's order, so every fixture written
	 *  before groups existed keeps working unchanged. Declare it only to set up a
	 *  group. */
	sidebar?: SidebarRow[];
	/** Rows the import dialog offers (F1). Also what `add_project` reads a
	 *  session count off, so importing a candidate looks like importing. */
	importCandidates?: ImportCandidate[];
	sessionsByProject?: Record<string, SessionSummary[]>;
	sessionPages?: Record<string, SessionPage>;
	terminalSpawnId?: TerminalId;
	/** What `terminal_list` answers: terminals the core already runs, adopted at
	 *  boot as after an app restart or a reload. */
	liveTerminals?: TerminalStatusDto[];
	/** What a host's `project.list` answers (ADR-0136). */
	hostProjects?: Project[];
	/** What `terminal.suspended` answers: sessions the core suspended before a
	 *  reload (issue #10). */
	suspendedSessions?: SuspendedSession[];
	delegationRequest?: AgentSessionStartEvent;
	delegations?: DelegationList;
	/** Make `terminal_spawn` reject with this `AppError`, as a missing CLI does. */
	terminalSpawnFails?: { kind: string; message: string };
	/** The id `shell_spawn` hands back in the browser lane (F23). Distinct from
	 *  `terminalSpawnId` so a test can tell a shell's PTY from its agent's. */
	shellSpawnId?: TerminalId;
	/** A server's core as a host (F51), by server id: absent is connected. A
	 *  `failed` host rejects every request with `{kind, message: error}`. */
	coreHosts?: Record<string, { state: 'connecting' | 'failed'; error?: string; kind?: string }>;
	/** A host's phones (F52): what `phone.status`, `phone.devices` and
	 *  `phone.audit` answer. `phone.allow` answers `devices[0]`. */
	phones?: {
		status?: import('@factorai/types').PhoneStatus;
		devices?: import('@factorai/types').PhoneDevice[];
		audit?: import('@factorai/types').PhoneAuditRow[];
	};
	/** The address book `list_servers` answers with (F45). */
	serverBook?: ServerBook;
	serverHostKey?: string;
	sshConfigHosts?: SshConfigHost[];
	/** What `sftp_list` answers, by path (F47). */
	remoteDirs?: Record<string, RemoteListing>;
	tunnels?: Tunnel[];
	filePick?: string;
	savePick?: string;
	vaultStatus?: VaultStatus;
	openCodeGoKeySource?: GoKeySource | null;
	/** Session id `start_session` hands back for a new-session click. */
	newSessionId?: string;
	/** What `session.handoff` answers (F53); absent, one built from its args. */
	handoff?: Omit<HandoffResult, 'resumed' | 'delivered'> & Partial<HandoffResult>;
	/** What `session.handoffOrigin` answers, by session id (F53). */
	handoffOrigins?: Record<string, HandoffOrigin>;
	/** Make `session.handoff` reject with this `AppError`, as a busy source does. */
	handoffFails?: { kind: string; message: string };
	searchHits?: SearchHit[];
	/** What `list_running_subagents` answers, for every session (F23). */
	runningSubagents?: RunningSubagent[];
	/** Directory listings keyed by absolute path, for the F12 file tree. */
	dirListings?: Record<string, DirListing>;
	/** File contents keyed by absolute path, for the F7 viewer. */
	files?: Record<string, FileContents>;
	/** Images keyed by absolute path, for the F7 viewer. An image-looking path
	 *  that isn't listed here rejects, which is the binary-card fallback. */
	images?: Record<string, ImageContents>;
	/** PDFs keyed by absolute path, for the F7 viewer. Same rule as `images`:
	 *  a `.pdf` path that isn't listed rejects, reaching the binary card. */
	pdfs?: Record<string, PdfContents>;
	/** Media probes keyed by absolute path, for the F7 viewer. Same rule as
	 *  `images`: a media-looking path that isn't listed rejects, reaching the
	 *  binary card. The bytes themselves never come through the bridge — the
	 *  smoke lane serves them over `mediaSrc`. */
	media?: Record<string, MediaProbe>;
	/** Repository state keyed by project path, for the F13 Changes tab. */
	gitStatuses?: Record<string, GitStatus>;
	/** Blobs keyed by `<rev>:<absolute path>`, for diff fixtures. `<rev>` is
	 *  `head`, `index`, or a commit SHA for `git_blob_at` (F18). */
	gitBlobs?: Record<string, FileContents>;
	/** Commit graph keyed by project path, for the F18 Graph tab. The mock pages
	 *  it by slicing `commits`, so one fixture exercises "Load more" too. */
	gitGraphs?: Record<string, GitGraph>;
	/** Branches and tags keyed by project path, for the F35 Git view. Absent means
	 *  a repository without commits (empty lists). */
	gitRefs?: Record<string, GitRefs>;
	/** Merge/rebase state keyed by project path (F35). Absent means `none`. */
	gitRepoStates?: Record<string, GitRepoState>;
	/** What `git_ask_agent` answers (F35). Absent makes it reject. */
	gitAskAgent?: string;
	/** Makes `git_op` reject with this error, as a missing `git` does. */
	gitOpFails?: AppError;
	/** Holds every `git_op` this long before it answers, as a slow remote does. */
	gitOpDelayMs?: number;
	/** Makes `git_op` resolve with this result (a non-zero exit). */
	gitOpResult?: GitOpResult;
	/** Checkouts per project path (F21). Absent means "one checkout, the project
	 *  itself" — the shape almost every project has, so a fixture only declares
	 *  this when the worktree behaviour is what it is testing. */
	gitWorktrees?: Record<string, GitWorktree[]>;
	/** Commit details keyed by SHA, for the F18 detail pane. */
	gitCommits?: Record<string, GitCommitDetail>;
	/** Version to report as downloaded and staged, for the F14 update badge.
	 *  The real updater is a Tauri plugin and inert in the browser, so this is
	 *  the only way to reach the `ready` state from a test. */
	updateReady?: string;
	/** Make the update check fail, for the F14 failure toast. `version` set
	 *  means an update was found and its install failed; absent, the lookup
	 *  itself did. */
	updateFails?: { message: string; version?: string };
	/** A check you ask for finds this version, downloads it for `downloadMs`
	 *  and stages it: the whole path the footer walks, for the guide's pictures. */
	updateFound?: { version: string; checkMs?: number; downloadMs?: number };
	/** Path the folder picker returns for "Add project" (F1). Absent means the
	 *  picker was cancelled — a native dialog can't be driven from a test. */
	folderPick?: string;
	/** Routines per project id (F22). Mutated by the create/update/delete mocks,
	 *  so a test can add one and see the list it lands in. */
	routinesByProject?: Record<string, Routine[]>;
	/** Canvas files per project id (F44). `create_canvas` appends to it, and
	 *  `read_canvas` answers from `files` by path, so a spec sees what it made. */
	canvasesByProject?: Record<string, CanvasEntry[]>;
	/** Canvas → linked session id, keyed `projectId|relPath` (F44). */
	canvasSessions?: Record<string, string>;
	/** The `profiles` table (F25). Mutated by the create/rename/default/delete
	 *  mocks, so a test can drive the section and read back what it did. Absent
	 *  means the one seeded default, which is what a fresh install has. */
	profiles?: Profile[];
	/** Fires waiting to be started (F22, ADR-0030). */
	pendingRoutineFires?: RoutineFireEvent[];
	/** The `settings` table (F11). Mutated by `set_setting`, so a test can Save
	 *  and then assert on what the next read returns. */
	settings?: Partial<Record<SettingKey, string>>;
	/** What the three-tier probe finds when nothing is overridden. Absent means
	 *  no `claude` on this machine, which is the honest browser-only answer. */
	claudeCli?: ClaudeCliStatus;
	/** The same for `codex` (F30). Absent means not installed, which hides the
	 *  launch menu and the default-agent choice — the single-agent UI. */
	codexCli?: ClaudeCliStatus;
	opencodeCli?: ClaudeCliStatus;
	/** Paths that are a working `claude`, mapped to the version they report — a
	 *  null version being the "found it, couldn't run --version" state. Anything
	 *  not listed validates as not installed, which is how a test reaches the
	 *  bad-path branch of the override field. */
	claudeBinaries?: Record<string, string | null>;
	/** The same for `codex` (F30). */
	codexBinaries?: Record<string, string | null>;
	opencodeBinaries?: Record<string, string | null>;
	/** What the `sops` probe finds (F27). Absent means no `sops` on this
	 *  machine, which is the honest browser-only answer and the state the
	 *  disabled Decrypt control exists for. */
	sopsStatus?: SopsStatus;
	/** Plaintext keyed by absolute path, for `sops_decrypt` (F27). A path that
	 *  is not listed rejects, which is how a spec reaches the failure banner. */
	sopsPlaintext?: Record<string, string>;
	/** What `gh_status` answers per project path (F31). Absent means no `gh` on
	 *  this machine, the honest browser-only answer, like `sopsStatus`. */
	ghStatuses?: Record<string, GhStatus>;
	/** `gh_pr_list` rows keyed by repo slug (`host/owner/name`). The state filter
	 *  is applied by the mock, so one list serves open, closed and merged. */
	ghPrLists?: Record<string, PrSummary[]>;
	/** `gh_pr_detail` keyed by `<slug>#<number>`. Absent rejects NotFound. */
	ghPrDetails?: Record<string, PrDetail>;
	/** `gh_pr_files` keyed by `<repoRoot>#<number>`. Absent rejects NotFound. */
	ghPrFiles?: Record<string, PrFiles>;
	/** `gh_pr_comments` keyed by `<slug>#<number>`. Absent answers `[]`. */
	ghPrComments?: Record<string, PrComment[]>;
	/** Makes `gh_pr_submit_review` reject with this error, so a test can reach
	 *  the "drafts are kept" path. */
	ghSubmitReviewFails?: AppError;
	/** Overrides for `gh_pr_checkout_plan`, keyed `<projectPath>#<number>`: what
	 *  the plan reports about `pr/<n>` (`branchExists`, `branchAt`). The rest is
	 *  computed from `ghPrDetails` and `gitWorktrees`. */
	ghPrCheckoutPlans?: Record<string, Partial<PrCheckoutPlan>>;
	/** Makes `gh_pr_checkout` reject with this error: the "nothing was added"
	 *  path. */
	ghPrCheckoutFails?: AppError;
	/** Blob text keyed by `<sha>:<relPath>`; absent answers null (no such file at
	 *  that commit). */
	ghBlobs?: Record<string, string>;
	/** What `get_usage` answers (usage monitor). Absent means no readings yet. */
	usage?: ProviderUsage[];
	/** What `get_taskbar_widget_config` answers; `set_taskbar_widget_config` writes
	 *  back into it. Absent means the widget's defaults. */
	taskbarWidget?: TaskbarWidgetConfig;
	/** `session_plan` keyed by session id. Absent answers null. */
	sessionPlans?: Record<string, PlanItem[]>;
	/** `session_usage` keyed by session id. Absent answers null. */
	sessionUsage?: Record<string, SessionUsage>;
	/** Project Intelligence (F33). The switch is `settings.projectIntelligence`,
	 *  as in the real app; this is what the commands answer once it is `on`. */
	intelligence?: IntelligenceFixture;
}

/**
 * What the mocked Project Intelligence commands answer. Everything is optional
 * and absent means empty, so a fixture states only what its test is about.
 * The candidate commands change the fixture's own objects, the way the real
 * ones change the table, so a refetch shows what a click did.
 */
interface IntelligenceFixture {
	/** Default: the Claude CLI, available, remote. */
	provider?: IntelligenceProviderInfo;
	/** Merged over an empty preview (no sessions, no signals). */
	preview?: Partial<AnalysisPreview>;
	/** The id `start_analysis` hands back. */
	runId?: string;
	/** `get_intelligence_run` by run id. */
	runs?: Record<string, IntelligenceRunDetail>;
	/** `latest_intelligence_run` by project id. */
	latestRuns?: Record<string, IntelligenceRunDetail>;
	/** `list_improvements` by project id. */
	improvements?: Record<string, ImprovementCandidate[]>;
	/** `prepare_instruction_change` by candidate id. */
	prepared?: Record<string, PreparedChange>;
	/** `prepare_revert` by candidate id. */
	revertPrepared?: Record<string, PreparedChange>;
	/** Makes every candidate-changing command and `start_analysis` reject. */
	fails?: AppError;
}

/** One mocked command call, recorded in order while a fixture is installed. */
interface MockCall {
	name: string;
	args?: Record<string, unknown>;
}

declare global {
	interface Window {
		__FACTORAI_TEST__?: TestFixture;
		/** Log of mocked command calls — lets smoke tests assert on the arguments
		 *  the renderer sent, not just on what it rendered. Only populated when a
		 *  fixture is installed. */
		__FACTORAI_TEST_CALLS__?: MockCall[];
		/** Fire a Rust→JS event at the renderer's listeners. Browser-only, and
		 *  only present once a fixture is installed — it is how a smoke test
		 *  reaches behaviour that only a backend event triggers. */
		__FACTORAI_EMIT__?: (event: string, payload: unknown) => void;
	}
}

function testFixture(): TestFixture | undefined {
	return typeof window !== 'undefined' ? window.__FACTORAI_TEST__ : undefined;
}

/** What the two Claude-CLI commands answer for one path, from the fixture's
 *  `claudeBinaries` map. An unlisted path is not an install — that is the branch
 *  the settings page's inline error hangs off. */
function agentStatusFor(
	agent: AgentId,
	path: string,
	fx: TestFixture | undefined,
): ClaudeCliStatus {
	const known = {
		claude: fx?.claudeBinaries,
		codex: fx?.codexBinaries,
		opencode: fx?.opencodeBinaries,
	}[agent];
	if (!path || !known || !(path in known)) {
		return { installed: false, binaryPath: null, version: null };
	}
	return { installed: true, binaryPath: path, version: known[path] ?? null };
}

/** The profile every install has: one default, on the boot directory. What
 *  `ensure_default` writes in Rust, so a fixture that says nothing about
 *  profiles still describes a real state rather than an empty table. */
function seededDefaultProfile(): Profile {
	return {
		id: 'profile-default',
		agent: 'claude',
		name: 'Default',
		configDir: '/home/mock/.claude',
		isDefault: true,
		isAppDefault: true,
		missing: false,
		createdAt: 0,
	};
}

/** `gh_pr_checkout_plan` for a fixture: the head and fork flag from the pull
 *  request, the main checkout and what already exists from `gitWorktrees`. */
function mockCheckoutPlan(
	fx: TestFixture | undefined,
	projectPath: string,
	number: number,
): PrCheckoutPlan {
	const status = fx?.ghStatuses?.[projectPath];
	const detail = status?.repo ? fx?.ghPrDetails?.[`${status.repo.slug}#${number}`] : undefined;
	if (!detail) throw { kind: 'NotFound', message: `pull request #${number} was not found` };
	const list = fx?.gitWorktrees?.[projectPath] ?? [];
	const main = list.find((w) => w.isMain)?.path ?? projectPath;
	const sep = main.includes('\\') ? '\\' : '/';
	const cut = main.lastIndexOf(sep);
	const parent = cut > 0 ? main.slice(0, cut) : main;
	let worktreePath = `${parent}${sep}${main.slice(cut + 1)}-pr-${number}`;
	for (let n = 2; list.some((w) => w.path === worktreePath); n += 1) {
		worktreePath = `${parent}${sep}${main.slice(cut + 1)}-pr-${number}-${n}`;
	}
	const existing = list.find(
		(w) =>
			!w.isMain &&
			w.exists &&
			(w.branch === `pr/${number}` || (w.head !== null && w.head === detail.headRefOid)),
	);
	return {
		mainPath: main,
		worktreePath,
		branch: `pr/${number}`,
		existing: existing ?? null,
		branchExists: false,
		branchAt: null,
		fromFork: detail.isCrossRepository,
		headOwner: detail.headOwner,
		headOid: detail.headRefOid,
		...fx?.ghPrCheckoutPlans?.[`${projectPath}#${number}`],
	} satisfies PrCheckoutPlan;
}

/** Project Intelligence is on when the fixture's `projectIntelligence` setting is
 *  `on` - the same row the real switch is. */
function mockIntelligenceOn(fx: TestFixture | undefined): boolean {
	return fx?.settings?.projectIntelligence === 'on';
}

function mockIntelligenceProvider(fx: TestFixture | undefined): IntelligenceProviderInfo {
	return (
		fx?.intelligence?.provider ?? {
			id: 'claude_cli',
			displayName: 'Claude Code CLI',
			remote: true,
			available: true,
			version: null,
			binaryPath: null,
			reason: null,
			detail: null,
		}
	);
}

/** What the real commands reject with: `Intelligence`, `<code>: <detail>`. */
function mockIntelligenceError(code: string, detail: string): AppError {
	return { kind: 'Intelligence', message: `${code}: ${detail}` };
}

function mockIntelligenceRequire(fx: TestFixture | undefined): void {
	if (!mockIntelligenceOn(fx)) {
		throw mockIntelligenceError(
			'disabled',
			'Project Intelligence is off. Turn it on in Settings to analyse sessions.',
		);
	}
}

/** A command's answer as the real one is: a new object every time. The candidate
 *  commands change the fixture's own objects, and handing those same objects back
 *  would make a refetch look unchanged to TanStack Query (structural sharing keeps
 *  the previous reference when it is `===`), so a click would change the fixture
 *  and not the screen - the opposite of what a Tauri round trip does. */
function mockFresh<V>(value: V): V {
	return structuredClone(value);
}

let mockImprovementEventId = 0;

/** The candidate commands, applied to the fixture's own candidate objects. */
function mockImprovementChange(
	fx: TestFixture | undefined,
	name: string,
	args: Record<string, unknown> | undefined,
): ImprovementCandidate {
	mockIntelligenceRequire(fx);
	if (fx?.intelligence?.fails) throw fx.intelligence.fails;
	const input = args?.input as { candidateId?: string } | undefined;
	const id = String(args?.candidateId ?? input?.candidateId ?? '');
	const candidate = Object.values(fx?.intelligence?.improvements ?? {})
		.flat()
		.find((c) => c.id === id);
	if (!candidate) throw mockIntelligenceError('candidate_not_found', `no improvement ${id}`);
	const now = Date.now();
	const event = (partial: Partial<ImprovementEvent> & Pick<ImprovementEvent, 'eventType'>) =>
		candidate.events.push({
			// Past any id the fixture gave its own events: the timeline is keyed by
			// it, and the real ones only ever increase.
			id: (mockImprovementEventId = Math.max(
				mockImprovementEventId + 1,
				...candidate.events.map((e) => e.id + 1),
			)),
			outcome: null,
			method: null,
			note: null,
			artifactPath: null,
			beforeHash: null,
			afterHash: null,
			createdAt: now,
			...partial,
		});
	switch (name) {
		case 'dismiss_improvement':
			candidate.status = 'dismissed';
			event({ eventType: 'dismissed', note: (args?.reason as string | undefined) ?? null });
			break;
		case 'mark_follow_up':
			candidate.followUp = Boolean(args?.followUp);
			event({ eventType: 'follow_up', outcome: candidate.followUp ? 'on' : 'off' });
			break;
		case 'record_implementation': {
			const prepared = fx?.intelligence?.prepared?.[id];
			candidate.status = 'implemented';
			candidate.implementation = {
				targetPath: String(args?.targetPath ?? prepared?.targetPath ?? ''),
				relativePath: prepared?.relativePath ?? '',
				beforeHash: prepared?.baseHash ?? null,
				afterHash: String(args?.expectedHash ?? ''),
				createdFile: prepared?.createdFile ?? false,
				implementedAt: now,
			};
			event({
				eventType: 'implemented',
				artifactPath: prepared?.relativePath ?? null,
				beforeHash: prepared?.baseHash ?? null,
				afterHash: String(args?.expectedHash ?? ''),
			});
			break;
		}
		case 'record_verification': {
			const v = input as { method?: string; outcome?: string; note?: string | null } | undefined;
			event({
				eventType: 'verification',
				method: v?.method ?? null,
				outcome: v?.outcome ?? null,
				note: v?.note ?? null,
			});
			break;
		}
		case 'mark_retained':
			candidate.status = 'retained';
			event({ eventType: 'retained', note: (args?.reason as string | undefined) ?? null });
			break;
		case 'record_revert':
			candidate.status = 'reverted';
			event({ eventType: 'reverted', afterHash: String(args?.expectedHash ?? '') });
			break;
	}
	candidate.updatedAt = now;
	return candidate;
}

export async function mockInvoke<T>(name: string, args?: Record<string, unknown>): Promise<T> {
	const fx = testFixture();
	if (fx) {
		window.__FACTORAI_TEST_CALLS__ ??= [];
		window.__FACTORAI_TEST_CALLS__.push(
			name === 'set_open_code_go_key' ? { name } : { name, args },
		);
	}
	switch (name) {
		case 'list_projects':
			// Alphabetical, as the real command is since ADR-0025 — the order the
			// user arranged lives on the sidebar's rows, not here.
			return [...(fx?.projects ?? [])].sort((a, b) =>
				a.displayName.localeCompare(b.displayName, undefined, { sensitivity: 'base' }),
			) as unknown as T;
		case 'list_sidebar':
			return mockSidebar(fx) as unknown as T;
		case 'reorder_sidebar': {
			// Mutates the fixture so the renderer's next `list_sidebar` reflects it —
			// a no-op mock would make the whole feature untestable, since the point
			// of the smoke tests is that an arrangement survives a refetch.
			const order = (Array.isArray(args?.rows) ? args.rows : []) as SidebarOrder[];
			const rows = mockSidebar(fx);
			const byId = new Map<string, SidebarRow>();
			for (const row of rows) {
				byId.set(row.rowId, row);
				if (row.kind === 'group') {
					for (const child of row.children) byId.set(child.rowId, child as never);
				}
			}
			// The real command's strict check, mirrored, so a test can exercise the
			// renderer's rollback path.
			const seen = order.flatMap((r) =>
				r.kind === 'group' ? [r.rowId, ...r.children] : [r.rowId],
			);
			if (new Set(seen).size !== seen.length || seen.length !== byId.size) {
				throw new Error(`reorder_sidebar: got ${seen.length} rows for ${byId.size} in the sidebar`);
			}
			for (const id of seen) {
				if (!byId.has(id)) throw new Error(`reorder_sidebar: no such row ${id}`);
			}
			const next: SidebarRow[] = order.map((entry) => {
				if (entry.kind === 'project') {
					const row = byId.get(entry.rowId);
					if (!row || row.kind === 'group') {
						throw new Error(`reorder_sidebar: row ${entry.rowId} is a group, not a project`);
					}
					return row;
				}
				const row = byId.get(entry.rowId);
				if (!row || row.kind !== 'group') {
					throw new Error(`reorder_sidebar: row ${entry.rowId} is not a group`);
				}
				return {
					...row,
					children: entry.children.map((childId) => {
						const child = byId.get(childId);
						if (!child || child.kind === 'group') {
							throw new Error(`reorder_sidebar: ${childId} is a group and groups do not nest`);
						}
						return { rowId: child.rowId, project: child.project };
					}),
				};
			});
			if (fx) fx.sidebar = next;
			return undefined as unknown as T;
		}
		case 'create_group': {
			const name =
				typeof args?.name === 'string' && args.name.trim() ? args.name.trim() : 'New group';
			const row: SidebarRow = {
				kind: 'group',
				rowId: mockUuid(`group:${name}:${Date.now()}`),
				name,
				children: [],
			};
			// On top, as the real command does.
			if (fx) fx.sidebar = [row, ...mockSidebar(fx)];
			return row as unknown as T;
		}
		case 'rename_group': {
			const rowId = String(args?.rowId ?? '');
			const name = String(args?.name ?? '').trim();
			if (!name) throw new Error('a group needs a name');
			const rows = mockSidebar(fx);
			const target = rows.find((r) => r.rowId === rowId && r.kind === 'group');
			if (!target) throw new Error(`group ${rowId}`);
			if (fx) {
				fx.sidebar = rows.map((r) =>
					r.rowId === rowId && r.kind === 'group' ? { ...r, name } : r,
				);
			}
			return undefined as unknown as T;
		}
		case 'remove_group': {
			const rowId = String(args?.rowId ?? '');
			const rows = mockSidebar(fx);
			const index = rows.findIndex((r) => r.rowId === rowId && r.kind === 'group');
			if (index < 0) throw new Error(`group ${rowId}`);
			const group = rows[index];
			// **Spliced into the group's own position**, keeping the order they had
			// inside it — the same rule the real command implements.
			const freed: SidebarRow[] =
				group.kind === 'group'
					? group.children.map((c) => ({ kind: 'project', rowId: c.rowId, project: c.project }))
					: [];
			if (fx) fx.sidebar = [...rows.slice(0, index), ...freed, ...rows.slice(index + 1)];
			return undefined as unknown as T;
		}
		case 'add_project': {
			const path = String(args?.path ?? '');
			// Idempotent **by path**, not by id — that is the real command's rule
			// now that ids are uuids, and a test that re-adds a folder is asserting
			// exactly this.
			const existing = fx?.projects ?? [];
			const already = existing.find((p) => p.realPath === path);
			if (already) return already as unknown as T;
			const candidate = fx?.importCandidates?.find((c) => c.realPath === path);
			const project: Project = {
				id: mockUuid(path),
				realPath: path,
				displayName: path.split('/').filter(Boolean).pop() ?? path,
				lastSessionAt: candidate?.lastActivityAt ?? null,
				// A folder you just added has no profile of its own: it runs under the
				// default until somebody says otherwise (F25 slice 3).
				profileId: null,
				profileName: null,
				sessionCount: candidate?.sessionCount ?? 0,
				missing: candidate?.missing ?? false,
				// The mock bridge never runs inside WSL, so this is the answer the
				// real command gives on every platform the smoke suite runs on.
				windowsFilesystem: false,
			};
			// Write it back into the fixture so the next `list_projects` returns it,
			// as the real command's row would.
			if (fx) {
				fx.projects = [...existing, project];
				// And it stops being importable, the way the real candidate list
				// reports `alreadyOpen` against the workspace.
				for (const c of fx.importCandidates ?? []) {
					if (c.realPath === path) c.alreadyOpen = true;
				}
			}
			return project as unknown as T;
		}
		case 'remove_project': {
			const id = String(args?.id ?? '');
			if (fx) {
				const gone = fx.projects?.find((p) => p.id === id);
				fx.projects = (fx.projects ?? []).filter((p) => p.id !== id);
				// The index goes with the membership, so its sessions and its search
				// hits go too — the mock models that, or a test would "prove" the
				// removed project is still searchable.
				if (gone) {
					delete fx.sessionsByProject?.[id];
					fx.searchHits = (fx.searchHits ?? []).filter((h) => h.projectId !== id);
					for (const c of fx.importCandidates ?? []) {
						if (c.realPath === gone.realPath) c.alreadyOpen = false;
					}
				}
			}
			return undefined as unknown as T;
		}
		case 'list_import_candidates': {
			const agent = args?.agent ?? 'claude';
			return (fx?.importCandidates ?? []).filter((c) => c.agent === agent) as unknown as T;
		}
		case 'list_sessions': {
			const projectId = String(args?.projectId ?? '');
			return (fx?.sessionsByProject?.[projectId] ?? []) as unknown as T;
		}
		case 'get_session_tail': {
			const sessionId = String(args?.sessionId ?? '');
			return (fx?.sessionPages?.[sessionId] ?? {
				id: sessionId,
				events: [],
				offset: 0,
				limit: 0,
				total: 0,
			}) as unknown as T;
		}
		case 'set_session_pinned': {
			const sessionId = String(args?.sessionId ?? '');
			const pinned = Boolean(args?.pinned);
			if (fx) {
				// **The mock reorders, not just re-flags.** The real ordering is in the
				// command's `ORDER BY` — pinned group first, then recency — so a fixture
				// that only flipped the bit would let a smoke test pass on a list the
				// app never draws that way. Sub-agents stay under their parent, which
				// is the half of the sort that is easiest to lose.
				const byProject = fx.sessionsByProject ?? {};
				for (const [projectId, list] of Object.entries(byProject)) {
					if (!list.some((s) => s.id === sessionId)) continue;
					const flagged = list.map((s) => (s.id === sessionId ? { ...s, pinned } : s));
					const groupPinned = (s: (typeof flagged)[number]) =>
						flagged.find((x) => x.id === (s.subagentOf ?? s.id))?.pinned ?? false;
					byProject[projectId] = [...flagged].sort((a, b) => {
						const pin = Number(groupPinned(b)) - Number(groupPinned(a));
						if (pin !== 0) return pin;
						const leader = (s: (typeof flagged)[number]) =>
							flagged.find((x) => x.id === (s.subagentOf ?? s.id)) ?? s;
						const byGroup = leader(b).updatedAt - leader(a).updatedAt;
						if (byGroup !== 0) return byGroup;
						const parentFirst = Number(a.subagentOf !== null) - Number(b.subagentOf !== null);
						if (parentFirst !== 0) return parentFirst;
						return b.updatedAt - a.updatedAt;
					});
				}
			}
			return undefined as unknown as T;
		}
		case 'delete_session': {
			const sessionId = String(args?.sessionId ?? '');
			if (fx) {
				// The rows go, the same way the real command's transaction takes them
				// — including the sub-agents nested under it, which go with the
				// directory their parent's transcript lives in.
				const byProject = fx.sessionsByProject ?? {};
				for (const [projectId, list] of Object.entries(byProject)) {
					byProject[projectId] = list.filter(
						(s) => s.id !== sessionId && s.subagentOf !== sessionId,
					);
				}
				// And so does the search index, or a test would "prove" a deleted
				// session is still findable.
				fx.searchHits = (fx.searchHits ?? []).filter((h) => h.sessionId !== sessionId);
			}
			return undefined as unknown as T;
		}
		case 'list_running_subagents':
			return (fx?.runningSubagents ?? []) as unknown as T;
		case 'session_transcript_path': {
			const sessionId = String(args?.sessionId ?? '');
			// The real command reads the store key recorded at index time; the mock
			// has no store, so it composes the same shape from the fixture's project
			// path — enough for a test to assert what reached the clipboard.
			const project = Object.entries(fx?.sessionsByProject ?? {}).find(([, list]) =>
				list.some((s) => s.id === sessionId),
			);
			const summary = project?.[1].find((s) => s.id === sessionId);
			const encoded = (summary?.cwd ?? '/mock/project').replace(/\/+$/, '').replaceAll('/', '-');
			return `/mock/.claude/projects/${encoded}/${sessionId}.jsonl` as unknown as T;
		}
		case 'search_sessions': {
			const query = String(args?.query ?? '').trim();
			const projectId = args?.projectId ? String(args.projectId) : null;
			if (!query) return [] as unknown as T;
			const hits = (fx?.searchHits ?? []).filter((h) => !projectId || h.projectId === projectId);
			return hits as unknown as T;
		}
		case 'list_dir': {
			const path = String(args?.path ?? '');
			const listing = fx?.dirListings?.[path];
			// An unlisted path is an empty directory, not an error — fixtures only
			// declare the paths a test actually expands.
			return (listing ?? { entries: [], total: 0, truncated: false }) as unknown as T;
		}
		case 'read_file': {
			const path = String(args?.path ?? '');
			const file = fx?.files?.[path];
			// An unlisted path rejects like a deleted file, so the viewer's
			// not-found path is reachable from a fixture.
			if (!file) throw { kind: 'NotFound', message: `path ${path}` };
			// An uncapped read is never truncated — same as the backend. Lets a
			// fixture declare `truncated: true` and have "Show anyway" resolve it.
			if (args?.maxBytes === null) return { ...file, truncated: false } as unknown as T;
			return file as unknown as T;
		}
		case 'write_file': {
			// Writes into the fixture, so a spec can save and then reopen and see
			// what it saved — the round trip is the only part of this the mock can
			// honestly stand in for.
			const path = String(args?.path ?? '');
			const contents = String(args?.contents ?? '');
			const files = fx?.files;
			if (!files) throw { kind: 'Io', message: `no fixture file at ${path}` };
			const before = files[path];
			const written = {
				...(before ?? { path, isBinary: false }),
				path,
				contents,
				size: new TextEncoder().encode(contents).length,
				// Rust counts with `lines()`, where a trailing newline ends the last
				// line rather than starting an empty one.
				lineCount: contents === '' ? 0 : contents.replace(/\r?\n$/, '').split('\n').length,
				// What was written is what the editor held: valid UTF-8, whole.
				truncated: false,
				lossy: false,
				// Whatever the file was before the write it still is: nothing the
				// editor can save turns ciphertext into plaintext or back (F27).
				sopsEncrypted: before?.sopsEncrypted ?? false,
			} as FileContents;
			files[path] = written;
			// The command answers with the file it wrote, so the renderer can put
			// it straight into its cache — see `services::files::write_file`.
			return written as unknown as T;
		}
		case 'read_image': {
			const path = String(args?.path ?? '');
			const image = fx?.images?.[path];
			// Undeclared means "not a displayable image", which is how a fixture
			// reaches the fall-back-to-binary-card path without inventing bytes.
			if (!image) throw { kind: 'InvalidInput', message: `not a displayable image: ${path}` };
			return image as unknown as T;
		}
		case 'read_pdf': {
			const path = String(args?.path ?? '');
			const pdf = fx?.pdfs?.[path];
			// Undeclared means "not a PDF", the same way an undeclared image isn't
			// one — a fixture reaches the binary card by leaving the file out.
			if (!pdf) throw { kind: 'InvalidInput', message: `not a PDF: ${path}` };
			return pdf as unknown as T;
		}
		case 'probe_media': {
			const path = String(args?.path ?? '');
			const probe = fx?.media?.[path];
			// Undeclared means "not media", the same way an undeclared image
			// isn't one — a fixture reaches the binary card by leaving the file
			// out.
			if (!probe) throw { kind: 'InvalidInput', message: `not a media file: ${path}` };
			return probe as unknown as T;
		}
		case 'sops_decrypt': {
			// No `sops` and no keys in a browser: a fixture declares what the
			// plaintext would be, and a path it does not list rejects the way a
			// file none of your keys open does — which is the banner's path.
			const path = String(args?.path ?? '');
			const plain = fx?.sopsPlaintext?.[path];
			if (plain === undefined) {
				throw {
					kind: 'Process',
					message: 'none of your keys can decrypt this file. It is encrypted for age1example.',
				};
			}
			return plain as unknown as T;
		}
		case 'sops_encrypt': {
			// The mock has no `sops`, so "encrypting" is recording what would have
			// been written and handing back a file that still reads as ciphertext
			// — which is the half the renderer has to get right: the pane goes
			// back to the encrypted view, and the plaintext is gone.
			const path = String(args?.path ?? '');
			const plaintext = String(args?.plaintext ?? '');
			const files = fx?.files;
			const before = files?.[path];
			if (!files || !before) throw { kind: 'Io', message: `no fixture file at ${path}` };
			if (fx?.sopsPlaintext) fx.sopsPlaintext[path] = plaintext;
			const written = { ...before, size: before.size + 1 } as FileContents;
			files[path] = written;
			return written as unknown as T;
		}
		case 'sops_status':
			// The mocked bridge has no PATH and no child processes, so a fixture
			// declares the answer. Absent means a machine with no `sops` — the
			// state the disabled control exists for, and the one a spec that
			// never mentions SOPS should see.
			return (fx?.sopsStatus ?? {
				usable: false,
				binaryPath: null,
				version: null,
				tooOld: false,
			}) as unknown as T;
		// No filesystem to watch in the browser. The call is still recorded, so a
		// spec can assert the viewer subscribes on open and releases on close, and
		// `__FACTORAI_EMIT__('file:changed', …)` stands in for the watch firing.
		case 'reveal_in_file_manager':
			// There is no file manager to reach from a browser tab. Resolving
			// rather than rejecting keeps a smoke test able to click the button
			// and assert the path that was asked for, which is this button's whole
			// renderer-side contract.
			return undefined as unknown as T;
		case 'list_canvases':
			return (fx?.canvasesByProject?.[String(args?.projectId)] ?? []) as unknown as T;
		case 'create_canvas': {
			const projectId = String(args?.projectId);
			const title = String(args?.title);
			const root = fx?.projects?.find((p) => p.id === projectId)?.realPath ?? '';
			if (!fx) throw { kind: 'Io', message: 'no fixture' };
			const list = (fx.canvasesByProject ??= {})[projectId] ?? [];
			// The real slug rules live in Rust; a smoke test only needs a stable one.
			const slug =
				title
					.toLowerCase()
					.replace(/[^a-z0-9]+/g, '-')
					.replace(/^-|-$/g, '') || 'canvas';
			const path = `${root}/canvas/${slug}.canvas`;
			const entry: CanvasEntry = {
				projectId,
				path,
				relPath: `canvas/${slug}.canvas`,
				slug,
				title,
				modifiedMs: Date.now(),
			};
			fx.canvasesByProject[projectId] = [entry, ...list];
			const contents = `${JSON.stringify({ title, nodes: [], edges: [] }, null, 2)}
`;
			(fx.files ??= {})[path] = { path, contents, isBinary: false } as unknown as FileContents;
			return entry as unknown as T;
		}
		case 'read_canvas': {
			const path = String(args?.path);
			const file = fx?.files?.[path];
			if (!file) throw { kind: 'NotFound', message: `path ${path}` };
			return { contents: file.contents, sha256: mockSha(file.contents) } as unknown as T;
		}
		case 'write_canvas': {
			// The conditional write, as the Rust side does it: the hash the caller last
			// saw against what the "disk" holds now. A spec edits `files` to play the agent.
			const path = String(args?.path);
			const file = fx?.files?.[path];
			if (!file) return { kind: 'Conflict', diskSha256: null } as unknown as T;
			const disk = mockSha(file.contents);
			if (args?.expectedSha256 !== disk) {
				return { kind: 'Conflict', diskSha256: disk } as unknown as T;
			}
			const contents = String(args?.contents);
			file.contents = contents;
			return { kind: 'Written', sha256: mockSha(contents) } as unknown as T;
		}
		case 'get_canvas_session': {
			// Like the real join on `sessions`: a link to a session not indexed yet is null.
			const id = fx?.canvasSessions?.[`${args?.projectId}|${args?.relPath}`];
			const indexed = fx?.sessionsByProject?.[String(args?.projectId)]?.some((s) => s.id === id);
			return (indexed ? id : null) as unknown as T;
		}
		case 'set_canvas_session':
			if (fx)
				(fx.canvasSessions ??= {})[`${args?.projectId}|${args?.relPath}`] = String(args?.sessionId);
			return undefined as unknown as T;
		case 'list_canvas_origins': {
			const titles = new Map(
				(fx?.canvasesByProject?.[String(args?.projectId)] ?? []).map((c) => [c.relPath, c.title]),
			);
			return Object.entries(fx?.canvasSessions ?? {})
				.filter(([k]) => k.startsWith(`${args?.projectId}|`))
				.map(([k, sessionId]) => {
					const relPath = k.slice(String(args?.projectId).length + 1);
					return { sessionId, relPath, title: titles.get(relPath) ?? relPath };
				}) as unknown as T;
		}
		case 'list_delegations':
			return {
				active: (fx?.delegations?.active ?? []).filter((d) => d.projectId === args?.projectId),
				retired: fx?.delegations?.retired ?? [],
			} as unknown as T;
		case 'watch_canvas':
			return undefined as unknown as T;
		case 'unwatch_canvas':
			return true as unknown as T;
		case 'watch_file':
			return undefined as unknown as T;
		case 'unwatch_file':
			return true as unknown as T;
		case 'ide_mention':
			// No bridge in browser-only mode. Resolving rather than rejecting keeps
			// a smoke test able to click the menu item and assert what was asked
			// for, which is the half that can be tested here.
			return undefined as unknown as T;
		case 'ide_resync':
			// No bridge in browser-only mode, so there is nothing to announce.
			return undefined as unknown as T;
		case 'ide_report_ui':
			// Nothing listens in browser-only mode — there is no bridge to inform.
			return undefined as unknown as T;
		case 'path_kinds': {
			const paths = (args?.paths ?? []) as string[];
			// Derived from the fixtures a test already declares rather than from a
			// field of its own: anything the viewer can open is a file, anything
			// the tree can list is a directory. So a terminal link to a fixture
			// file works without the test saying so twice, and the two can never
			// disagree about what exists.
			return paths.map((path) => {
				if (fx?.files?.[path] || fx?.images?.[path]) return 'file';
				if (fx?.dirListings?.[path]) return 'directory';
				return 'missing';
			}) as unknown as T;
		}
		case 'git_status': {
			const projectPath = String(args?.projectPath ?? '');
			// An undeclared project is one without a repository — the panel's
			// "Not a git repository" state, reachable without a fixture.
			return (fx?.gitStatuses?.[projectPath] ?? {
				repoRoot: null,
				branch: null,
				head: null,
				changes: [],
				total: 0,
				truncated: false,
			}) as unknown as T;
		}
		case 'set_session_worktree':
			// Same reasoning as the revert below: a fixture's sessions carry the
			// `worktree` they were declared with, and the renderer's own store is
			// what moves the panel — so a test asserts the call was attempted.
			recordMockCall('set_session_worktree');
			return undefined as unknown as T;
		case 'clear_session_worktree':
			// Nothing to forget in a fixture: the mock's sessions carry whatever
			// `worktree` they were declared with, and a test that needs the revert
			// asserts the call was attempted.
			recordMockCall('clear_session_worktree');
			return undefined as unknown as T;
		case 'git_worktrees': {
			const projectPath = String(args?.projectPath ?? '');
			// An undeclared project is one with a single checkout — which is what
			// `gitStatuses` alone describes, so the common fixture needs no change.
			// An *empty array* is the honest answer for "not a repository", and it
			// is what a project with no `gitStatuses` entry gets too.
			return (fx?.gitWorktrees?.[projectPath] ?? []) as unknown as T;
		}
		case 'git_blob': {
			const key = `${String(args?.rev ?? '')}:${String(args?.path ?? '')}`;
			// Absent means "the file doesn't exist at that revision", which is an
			// added or deleted file — null, never a rejection.
			return (fx?.gitBlobs?.[key] ?? null) as unknown as T;
		}
		case 'git_blob_at': {
			// Same store as `git_blob`, keyed by SHA instead of `head`/`index`.
			const key = `${String(args?.commit ?? '')}:${String(args?.path ?? '')}`;
			return (fx?.gitBlobs?.[key] ?? null) as unknown as T;
		}
		case 'git_op': {
			// The call is recorded above with its arguments; a spec asserts on that.
			if (fx?.gitOpDelayMs) await new Promise((r) => setTimeout(r, fx.gitOpDelayMs));
			if (fx?.gitOpFails) throw fx.gitOpFails;
			if (fx?.gitOpResult) return fx.gitOpResult as unknown as T;
			const kind = String((args?.op as GitOp | undefined)?.kind ?? '');
			return { command: `git ${kind}`, ok: true, stdout: '', stderr: '' } as unknown as T;
		}
		case 'git_ask_agent':
			if (fx?.gitAskAgent === undefined) throw new Error('no agent in the mock');
			return fx.gitAskAgent as unknown as T;
		case 'git_ask_cancel':
			return undefined as unknown as T;
		case 'git_check_proposed': {
			// The browser has no allowlist to run; a line is refused only if it
			// is not a plain `git <subcommand>` line, which is enough for the UI.
			const lines = (Array.isArray(args?.lines) ? args.lines : []) as string[];
			return lines.map((l) =>
				/^git\s+[a-z]/.test(l) && !/[|&;<>$`()]|reset|--force/.test(l) ? null : 'not a git command',
			) as unknown as T;
		}
		case 'git_run_proposed': {
			const lines = (Array.isArray(args?.lines) ? args.lines : []) as string[];
			return lines.map((command) => ({
				command,
				ok: true,
				stdout: '',
				stderr: '',
			})) as unknown as T;
		}
		case 'git_refs': {
			const projectPath = String(args?.projectPath ?? '');
			return (fx?.gitRefs?.[projectPath] ?? {
				head: null,
				headSha: null,
				local: [],
				remotes: [],
				tags: [],
				stashes: [],
			}) as unknown as T;
		}
		case 'git_repo_state': {
			const projectPath = String(args?.projectPath ?? '');
			return (fx?.gitRepoStates?.[projectPath] ?? {
				op: 'none',
				conflicted: [],
				theirs: null,
			}) as unknown as T;
		}
		case 'git_file_patch':
			return '' as unknown as T;
		case 'gh_status': {
			// No `gh` in a browser: a fixture declares the answer per project, and
			// absent is the honest "not installed" the panel's empty state is for.
			const projectPath = String(args?.projectPath ?? '');
			return (fx?.ghStatuses?.[projectPath] ?? {
				state: 'notInstalled',
				binaryPath: null,
				version: null,
				login: null,
				repo: null,
				repoRoot: null,
				message: null,
			}) as unknown as T;
		}
		case 'gh_pr_list': {
			const status = fx?.ghStatuses?.[String(args?.projectPath ?? '')];
			if (!status?.repo) throw { kind: 'NotFound', message: 'no pull requests for this project' };
			const state = String(args?.state ?? 'open');
			const rows = fx?.ghPrLists?.[status.repo.slug] ?? [];
			return rows.filter((pr) => state === 'all' || pr.state === state) as unknown as T;
		}
		case 'gh_pr_detail': {
			const status = fx?.ghStatuses?.[String(args?.projectPath ?? '')];
			const detail = status?.repo
				? fx?.ghPrDetails?.[`${status.repo.slug}#${Number(args?.number)}`]
				: undefined;
			if (!detail) {
				throw { kind: 'NotFound', message: `pull request #${Number(args?.number)} was not found` };
			}
			return detail as unknown as T;
		}
		case 'gh_pr_files': {
			const status = fx?.ghStatuses?.[String(args?.projectPath ?? '')];
			const files = status?.repoRoot
				? fx?.ghPrFiles?.[`${status.repoRoot}#${Number(args?.number)}`]
				: undefined;
			if (!files) {
				throw {
					kind: 'NotFound',
					message: `the files of pull request #${Number(args?.number)} were not found`,
				};
			}
			return files as unknown as T;
		}
		case 'gh_pr_comments': {
			const status = fx?.ghStatuses?.[String(args?.projectPath ?? '')];
			const rows = status?.repo
				? fx?.ghPrComments?.[`${status.repo.slug}#${Number(args?.number)}`]
				: undefined;
			return (rows ?? []) as unknown as T;
		}
		case 'gh_pr_submit_review': {
			if (fx?.ghSubmitReviewFails) throw fx.ghSubmitReviewFails;
			const status = fx?.ghStatuses?.[String(args?.projectPath ?? '')];
			const number = Number(args?.number);
			const detail = status?.repo ? fx?.ghPrDetails?.[`${status.repo.slug}#${number}`] : undefined;
			const event = (args?.review as ReviewSubmission | undefined)?.event;
			const state =
				event === 'APPROVE'
					? 'APPROVED'
					: event === 'REQUEST_CHANGES'
						? 'CHANGES_REQUESTED'
						: 'COMMENTED';
			return {
				id: 1,
				url: `${detail?.url ?? `https://github.com/o/r/pull/${number}`}#pullrequestreview-1`,
				state,
			} as unknown as T;
		}
		case 'gh_pr_checkout_plan':
			return mockCheckoutPlan(
				fx,
				String(args?.projectPath ?? ''),
				Number(args?.number),
			) as unknown as T;
		case 'gh_pr_checkout': {
			const projectPath = String(args?.projectPath ?? '');
			const number = Number(args?.number);
			if (fx?.ghPrCheckoutFails) throw fx.ghPrCheckoutFails;
			const plan = mockCheckoutPlan(fx, projectPath, number);
			if (plan.existing) return plan.existing as unknown as T;
			const made: GitWorktree = {
				path: plan.worktreePath,
				name: plan.worktreePath.split(/[\\/]/).pop() ?? null,
				branch: args?.detached ? null : plan.branch,
				head: String(args?.headOid ?? plan.headOid),
				isMain: false,
				locked: false,
				prunable: false,
				exists: true,
			};
			if (fx) {
				fx.gitWorktrees = {
					...fx.gitWorktrees,
					[projectPath]: [...(fx.gitWorktrees?.[projectPath] ?? []), made],
				};
			}
			return made as unknown as T;
		}
		case 'gh_pr_blob': {
			// A missing entry is "no such file at that commit" (an added file's
			// merge-base side), not a rejection.
			const relPath = String(args?.relPath ?? '');
			const text = fx?.ghBlobs?.[`${String(args?.sha ?? '')}:${relPath}`];
			if (text === undefined) return null as unknown as T;
			return {
				path: relPath,
				contents: text,
				size: text.length,
				isBinary: false,
				truncated: false,
				lineCount: text ? text.replace(/\n$/, '').split('\n').length : 0,
				lossy: false,
				sopsEncrypted: false,
			} as unknown as T;
		}
		case 'git_graph': {
			const projectPath = String(args?.projectPath ?? '');
			const graph = fx?.gitGraphs?.[projectPath];
			// An undeclared project has no repository — the tab's "Not a git
			// repository" state, reachable without a fixture.
			if (!graph) {
				return {
					repoRoot: null,
					commits: [],
					laneCount: 0,
					refsDigest: '',
					hasMore: false,
				} as unknown as T;
			}
			// Page by slicing, so one fixture covers paging as well as the first
			// screen — and `hasMore` is derived rather than declared, which stops a
			// fixture claiming a page that doesn't exist.
			const offset = Number(args?.offset ?? 0);
			const limit = Number(args?.limit ?? graph.commits.length);
			const commits = graph.commits.slice(offset, offset + limit);
			return {
				...graph,
				commits,
				hasMore: offset + commits.length < graph.commits.length,
			} as unknown as T;
		}
		case 'git_commit': {
			const sha = String(args?.sha ?? '');
			// Absent means the SHA no longer resolves, which is a stale row.
			return (fx?.gitCommits?.[sha] ?? null) as unknown as T;
		}
		case 'resolve_project_path':
			return null as unknown as T;
		case 'get_usage':
			return (fx?.usage ?? []) as unknown as T;
		case 'get_taskbar_widget_config':
			return (fx?.taskbarWidget ?? DEFAULT_TASKBAR_WIDGET) as unknown as T;
		case 'set_taskbar_widget_config':
			if (fx) fx.taskbarWidget = args?.config as TaskbarWidgetConfig;
			return undefined as unknown as T;
		case 'session_plan':
			return (fx?.sessionPlans?.[String(args?.sessionId ?? '')] ?? null) as unknown as T;
		case 'session_usage':
			return (fx?.sessionUsage?.[String(args?.sessionId ?? '')] ?? null) as unknown as T;
		case 'list_profiles':
			return (fx?.profiles ?? [seededDefaultProfile()]) as unknown as T;
		case 'create_profile': {
			const input = args?.input as ProfileInput;
			const list = fx?.profiles ?? [seededDefaultProfile()];
			// The two refusals worth having in the browser lane, because they are
			// the form's error paths rather than the database's: Rust enforces both
			// with a UNIQUE index, and a test that cannot reach them cannot check
			// that the message is shown.
			if (list.some((p) => p.name === input.name.trim())) {
				throw { kind: 'InvalidInput', message: 'a profile with that name already exists' };
			}
			if (list.some((p) => p.configDir === input.configDir.trim())) {
				throw {
					kind: 'InvalidInput',
					message: 'another profile already uses that directory',
				};
			}
			const created: Profile = {
				id: `profile-${list.length + 1}`,
				agent: input.agent ?? 'claude',
				name: input.name.trim(),
				configDir: input.configDir.trim(),
				isDefault: false,
				isAppDefault: false,
				missing: false,
				createdAt: Date.now(),
			};
			if (fx) fx.profiles = [...list, created];
			return created as unknown as T;
		}
		case 'rename_profile': {
			const id = String(args?.id ?? '');
			const name = String(args?.name ?? '').trim();
			const list = fx?.profiles ?? [seededDefaultProfile()];
			const updated = list.map((p) => (p.id === id ? { ...p, name } : p));
			if (fx) fx.profiles = updated;
			return updated.find((p) => p.id === id) as unknown as T;
		}
		case 'set_default_profile': {
			const id = String(args?.id ?? '');
			const list = fx?.profiles ?? [seededDefaultProfile()];
			// One default per agent, the same invariant the partial unique index
			// holds in Rust — so a mock that promoted without demoting would let a
			// test pass on a state the real table cannot be in.
			const agent = list.find((p) => p.id === id)?.agent;
			const updated = list.map((p) =>
				p.agent === agent
					? { ...p, isDefault: p.id === id, isAppDefault: p.id === id && p.isAppDefault }
					: p,
			);
			if (fx) fx.profiles = updated;
			return updated.find((p) => p.id === id) as unknown as T;
		}
		case 'set_app_default_profile': {
			const id = String(args?.id ?? '');
			const list = fx?.profiles ?? [seededDefaultProfile()];
			const agent = list.find((p) => p.id === id)?.agent;
			// One app default across agents, one default per agent — the two
			// invariants `set_app_default` holds in one transaction.
			const updated = list.map((p) => ({
				...p,
				isDefault: p.agent === agent ? p.id === id : p.isDefault,
				isAppDefault: p.id === id,
			}));
			if (fx) fx.profiles = updated;
			return updated.find((p) => p.id === id) as unknown as T;
		}
		case 'delete_profile': {
			const id = String(args?.id ?? '');
			const list = fx?.profiles ?? [seededDefaultProfile()];
			if (list.find((p) => p.id === id)?.isDefault) {
				throw {
					kind: 'InvalidInput',
					message: 'this is the default profile — make another one the default first',
				};
			}
			if (fx) fx.profiles = list.filter((p) => p.id !== id);
			return undefined as unknown as T;
		}
		case 'set_project_profile': {
			const projectId = String(args?.projectId ?? '');
			const profileId = args?.profileId as string | null;
			// Written back into the fixture, the way `set_setting` is: the sidebar and
			// the picker both read the assignment off `projects`, so a mock that did
			// not store it would show the tick springing back.
			const profile = (fx?.profiles ?? [seededDefaultProfile()]).find((p) => p.id === profileId);
			if (fx?.projects) {
				fx.projects = fx.projects.map((p) =>
					p.id === projectId
						? {
								...p,
								profileId: profile?.id ?? null,
								profileName: profile?.name ?? null,
								agent: 'claude',
							}
						: p,
				);
			}
			return undefined as unknown as T;
		}
		case 'suggest_profile_dir': {
			// `$HOME` is not knowable here, so the browser lane says so in the
			// path rather than inventing one that looks real.
			const slug = String(args?.name ?? '')
				.trim()
				.toLowerCase()
				.replace(/[^a-z0-9]+/g, '-')
				.replace(/^-|-$/g, '');
			return `/home/mock/.factorai/profiles/${slug}` as unknown as T;
		}
		case 'list_routines': {
			const projectId = String(args?.projectId ?? '');
			return (fx?.routinesByProject?.[projectId] ?? []) as unknown as T;
		}
		case 'create_routine': {
			const input = args?.input as RoutineInput;
			// The real command refuses an expression it cannot parse, and the
			// editor's error path is the thing worth testing here.
			if (!/^\S+( \S+){4}$/.test(input.cron.trim())) {
				throw new Error(`not a cron expression: ${input.cron}`);
			}
			const routine: Routine = {
				id: mockUuid(`routine:${input.projectId}:${input.name}`),
				projectId: input.projectId,
				name: input.name,
				cron: input.cron,
				prompt: input.prompt,
				enabled: input.enabled,
				catchupHours: input.catchupHours,
				lastFireAt: null,
				lastRunAt: null,
				lastSessionId: null,
				lastSkippedAt: null,
				lastError: null,
				createdAt: Date.now(),
				// A routine the human wrote at the editor, which is the only kind
				// the mock bridge can produce — the routine tools live on the IDE
				// bridge, which browser-only mode has no socket for.
				createdBySessionId: null,
				lastModifiedBySessionId: null,
				nextRunAt: null,
			};
			if (fx) {
				fx.routinesByProject ??= {};
				fx.routinesByProject[input.projectId] = [
					...(fx.routinesByProject[input.projectId] ?? []),
					routine,
				];
			}
			return routine as unknown as T;
		}
		case 'update_routine': {
			const id = String(args?.id ?? '');
			const input = args?.input as RoutineInput;
			const list = fx?.routinesByProject?.[input.projectId] ?? [];
			const updated = list.map((r) => (r.id === id ? { ...r, ...input } : r));
			if (fx?.routinesByProject) fx.routinesByProject[input.projectId] = updated;
			return (updated.find((r) => r.id === id) ?? null) as unknown as T;
		}
		case 'delete_routine': {
			const id = String(args?.id ?? '');
			for (const [projectId, list] of Object.entries(fx?.routinesByProject ?? {})) {
				if (fx?.routinesByProject) {
					fx.routinesByProject[projectId] = list.filter((r) => r.id !== id);
				}
			}
			return undefined as unknown as T;
		}
		case 'set_routine_enabled': {
			const id = String(args?.id ?? '');
			const enabled = args?.enabled === true;
			for (const [projectId, list] of Object.entries(fx?.routinesByProject ?? {})) {
				if (fx?.routinesByProject) {
					fx.routinesByProject[projectId] = list.map((r) => (r.id === id ? { ...r, enabled } : r));
				}
			}
			return undefined as unknown as T;
		}
		case 'routine_pending_fires':
			// Nothing waits in browser-only mode unless a fixture says so — which is
			// how a spec exercises the drain, since the event half of this path
			// cannot be replayed to a listener that was not there.
			return (fx?.pendingRoutineFires ?? []) as unknown as T;
		case 'run_routine_now':
			// Nothing spawns in browser-only mode, and there is no runner to ask —
			// so the honest answer is the one a capped run gives.
			return {
				outcome: 'capped',
				sessionId: null,
				message: 'no runner in browser-only mode',
			} as unknown as T;
		case 'get_setting': {
			const key = String(args?.key ?? '') as SettingKey;
			// Absent is a real answer — it is what "no override, keep probing"
			// looks like, and the settings page's placeholder depends on it.
			return (fx?.settings?.[key] ?? null) as unknown as T;
		}
		case 'set_setting': {
			// Written back into the fixture so a test can reopen the modal and see
			// what Save did, the way the real table would.
			const key = String(args?.key ?? '') as SettingKey;
			const value = args?.value;
			if (fx) {
				fx.settings ??= {};
				if (typeof value === 'string') fx.settings[key] = value;
				else delete fx.settings[key];
			}
			return undefined as unknown as T;
		}
		// ── Project Intelligence (F33) ──
		case 'get_intelligence_status': {
			const enabled = mockIntelligenceOn(fx);
			return {
				enabled,
				provider: enabled ? mockIntelligenceProvider(fx) : null,
			} satisfies IntelligenceStatus as unknown as T;
		}
		case 'preview_analysis': {
			mockIntelligenceRequire(fx);
			return {
				projectId: String(args?.projectId ?? ''),
				sessionLimit: 20,
				sessionCount: 0,
				byAgent: [],
				excludedRunning: 0,
				excludedSubagents: 0,
				unreadable: 0,
				signals: [],
				signalsCapped: false,
				estimatedPayloadBytes: 0,
				instructionFile: null,
				provider: mockIntelligenceProvider(fx),
				previewHash: 'mock-preview-hash',
				...fx?.intelligence?.preview,
			} satisfies AnalysisPreview as unknown as T;
		}
		case 'start_analysis':
			mockIntelligenceRequire(fx);
			if (fx?.intelligence?.fails) throw fx.intelligence.fails;
			return { runId: fx?.intelligence?.runId ?? 'mock-run' } satisfies StartedRun as unknown as T;
		case 'cancel_analysis':
			return undefined as unknown as T;
		case 'get_intelligence_run': {
			mockIntelligenceRequire(fx);
			const run = fx?.intelligence?.runs?.[String(args?.runId ?? '')];
			if (!run) throw mockIntelligenceError('run_not_found', 'no such analysis in the fixture');
			return mockFresh(run) as unknown as T;
		}
		case 'latest_intelligence_run':
			mockIntelligenceRequire(fx);
			return mockFresh(
				fx?.intelligence?.latestRuns?.[String(args?.projectId ?? '')] ?? null,
			) as unknown as T;
		case 'list_improvements':
			mockIntelligenceRequire(fx);
			return mockFresh(
				fx?.intelligence?.improvements?.[String(args?.projectId ?? '')] ?? [],
			) as unknown as T;
		case 'prepare_instruction_change': {
			mockIntelligenceRequire(fx);
			const prepared = fx?.intelligence?.prepared?.[String(args?.candidateId ?? '')];
			if (!prepared)
				throw mockIntelligenceError('invalid_state', 'no prepared change in the fixture');
			return prepared as unknown as T;
		}
		case 'prepare_revert': {
			mockIntelligenceRequire(fx);
			const prepared = fx?.intelligence?.revertPrepared?.[String(args?.candidateId ?? '')];
			if (!prepared)
				throw mockIntelligenceError('invalid_state', 'no prepared revert in the fixture');
			return prepared as unknown as T;
		}
		case 'dismiss_improvement':
		case 'mark_follow_up':
		case 'record_implementation':
		case 'record_verification':
		case 'mark_retained':
		case 'record_revert':
			return mockImprovementChange(fx, name, args) as unknown as T;
		case 'check_agent_cli': {
			// Honours the override exactly as the real command does, so a fixture
			// that sets one sees the settings page report it.
			const entry = AGENTS.find((a) => a.id === args?.agent) ?? AGENTS[0];
			const override = fx?.settings?.[entry.setting];
			if (override) return agentStatusFor(entry.id, override, fx) as unknown as T;
			const detected = { claude: fx?.claudeCli, codex: fx?.codexCli, opencode: fx?.opencodeCli }[
				entry.id
			];
			return (detected ?? {
				installed: false,
				binaryPath: null,
				version: null,
			}) as unknown as T;
		}
		case 'validate_agent_binary':
			return agentStatusFor(
				AGENTS.find((a) => a.id === args?.agent)?.id ?? 'claude',
				String(args?.path ?? ''),
				fx,
			) as unknown as T;
		case 'resolve_delegation':
			return (args?.approve && fx?.delegationRequest?.delegationId === args.id
				? fx?.delegationRequest
				: null) as unknown as T;
		case 'session_handoff':
			if (fx?.handoffFails) throw fx.handoffFails;
			return {
				resumed: false,
				delivered: false,
				...(fx?.handoff ?? {
					sessionId: fx?.newSessionId ?? '00000000-0000-4000-8000-000000000000',
					agent: args?.agent,
					prompt: `Continuing session ${String(args?.sessionId)}`,
					cwd: '/',
					worktree: null,
					omitted: 0,
				}),
			} as unknown as T;
		case 'session_handoff_origin':
			return (fx?.handoffOrigins?.[String(args?.sessionId)] ?? null) as unknown as T;
		case 'start_session':
			// The real command may hand back a live never-messaged session instead
			// of a fresh id (it probes the transcript on disk). The mock always
			// returns the same id — simulating the reuse rule here would only
			// assert the mock, and the renderer's path is identical either way.
			return (fx?.newSessionId ?? '00000000-0000-4000-8000-000000000000') as unknown as T;
		case 'terminal_spawn': {
			if (fx?.terminalSpawnFails) throw fx.terminalSpawnFails;
			// The agent Rust would resolve: the launch override, else Claude — the
			// mock has no profiles table to consult and no `agent.default` reader.
			const opts = args?.opts as SpawnOpts | undefined;
			const agent: AgentId =
				opts?.agent ?? AGENTS.find((a) => a.id === fx?.settings?.agentDefault)?.id ?? 'claude';
			return { id: fx?.terminalSpawnId ?? 'mock-terminal-id', agent } as unknown as T;
		}
		case 'core_project_list':
			return (fx?.hostProjects ?? []) as unknown as T;
		case 'core_project_add': {
			// A host's `project.add` (ADR-0136): the host checks the folder.
			const path = String(args?.path ?? '');
			if (!path.startsWith('/')) {
				throw { kind: 'InvalidInput', message: `not an absolute path: ${path}` };
			}
			const name = path.split('/').filter(Boolean).pop() ?? path;
			return {
				id: `host-project:${path}`,
				realPath: path,
				displayName: name,
				lastSessionAt: null,
				sessionCount: 0,
				missing: false,
			} as unknown as T;
		}
		case 'shell_spawn':
			// Distinct per spawn unless a fixture pins one: two panes of one chip
			// (F24) each have a PTY, and a store keyed by terminal id would fold
			// them into one if the mock handed both the same name.
			mockShellSpawns += 1;
			return (fx?.shellSpawnId ?? `mock-shell-id-${mockShellSpawns}`) as unknown as T;
		case 'list_servers':
			return (fx?.serverBook ?? { folders: [], servers: [], problems: [] }) as unknown as T;
		case 'ssh_config_hosts':
			return (fx?.sshConfigHosts ?? []) as unknown as T;
		case 'open_code_go_key_source': {
			const source = fx?.openCodeGoKeySource ?? null;
			return { source, status: source ? 'unavailable' : 'noKey' } as T;
		}
		case 'set_open_code_go_key': {
			const source = args?.key ? 'saved' : null;
			if (fx) fx.openCodeGoKeySource = source;
			return { source, status: source ? 'unavailable' : 'noKey' } as T;
		}
		case 'vault_status':
		case 'vault_unlock':
		case 'vault_lock':
		case 'vault_set_master_password':
			return (fx?.vaultStatus ?? {
				mode: 'keychain',
				locked: false,
				keychainError: null,
			}) as unknown as T;
		case 'save_server': {
			const input = args?.input as ServerInput;
			return {
				hasPassword: !!input.password,
				hasPrivateKey: !!input.privateKey,
				hasPassphrase: !!input.passphrase,
				connected: false,
				startDir: null,
				folderId: null,
				keyPath: null,
				...input,
				id: input.id ?? 'mock-server-id',
			} as unknown as T;
		}
		case 'create_server_folder':
			return {
				id: 'mock-folder-id',
				name: args?.name,
				projectId: args?.projectId ?? null,
			} as unknown as T;
		case 'server_open_shell':
			if (fx?.serverHostKey && args?.acceptFingerprint !== fx.serverHostKey) {
				throw { kind: 'HostKey', message: fx.serverHostKey };
			}
			mockShellSpawns += 1;
			return `mock-ssh-id-${mockShellSpawns}` as unknown as T;
		case 'server_agent_project':
			return {
				id: `server-project-${args?.serverId}`,
				realPath: `/data/servers/${args?.serverId}`,
				displayName: 'server',
				missing: false,
			} as unknown as T;
		case 'phone_status':
			return (fx?.phones?.status ?? {
				available: true,
				listening: false,
				hostKeyFingerprint: 'SHA256:mockhostkey',
				cap: ['read', 'answer', 'input', 'lifecycle', 'device-self'],
				candidates: [
					{ ip: '127.0.0.1', iface: 'lo' },
					{ ip: '10.0.0.4', iface: 'eth0' },
					{ ip: '100.101.2.3', iface: 'tailscale0' },
				],
			}) as unknown as T;
		case 'phone_listen':
			return (args?.bind === null
				? { available: true, listening: false, candidates: [] }
				: {
						available: true,
						listening: true,
						bind: args?.bind,
						port: args?.port ?? 6768,
						hostKeyFingerprint: 'SHA256:mockhostkey',
						candidates: [],
					}) as unknown as T;
		case 'phone_offer':
			return {
				offerId: 'mock-offer',
				url: 'locus://pair?code=bW9jay1vZmZlcg',
				expiresAt: Math.floor(Date.now() / 1000) + 600,
			} as unknown as T;
		case 'phone_allow':
			return (args?.allow ? (fx?.phones?.devices?.[0] ?? null) : null) as unknown as T;
		case 'phone_devices':
			return (fx?.phones?.devices ?? []) as unknown as T;
		case 'phone_audit':
			return (fx?.phones?.audit ?? []) as unknown as T;
		case 'phone_cancel_offer':
			return null as unknown as T;
		case 'phone_revoke':
			return { revoked: [args?.deviceId] } as unknown as T;
		case 'sftp_list': {
			const path = (args?.path as string) || '~';
			return (fx?.remoteDirs?.[path] ?? { path, entries: [], truncated: false }) as unknown as T;
		}
		case 'list_tunnels':
			return (fx?.tunnels ?? []) as unknown as T;
		case 'save_tunnel':
			return { ...(args?.tunnel as Tunnel), id: 'mock-tunnel-id' } as unknown as T;
		case 'server_end_tab':
		case 'delete_tunnel':
		case 'tunnel_start':
		case 'tunnel_stop':
			return undefined as unknown as T;
		case 'sftp_upload':
			return `${args?.remoteDir}/uploaded` as unknown as T;
		case 'sftp_download':
		case 'sftp_mkdir':
		case 'sftp_rename':
		case 'sftp_remove':
		case 'agent_terminal_answer':
		case 'agent_link_terminal':
		case 'agent_unlink_terminal':
		case 'delete_server':
		case 'rename_server_folder':
		case 'delete_server_folder':
		case 'fix_server_file':
		case 'server_disconnect':
			return undefined as unknown as T;
		case 'shell_name':
			return 'zsh' as unknown as T;
		case 'terminal_write':
		case 'terminal_resize':
		case 'terminal_kill':
		case 'shell_kill_for_project':
		case 'app_quit_confirmed':
		case 'app_quit_keep':
			return undefined as unknown as T;
		case 'terminal_list':
			return (fx?.liveTerminals ?? []) as unknown as T;
		case 'terminal_suspended':
			return (fx?.suspendedSessions ?? []) as unknown as T;
		// A browser has no web process of ours to lose, so there is never
		// anything to report (ADR-0059).
		case 'webview_crash_notice':
		// No second app beside a browser.
		case 'sibling_core_notice':
			return null as unknown as T;
		default:
			throw new Error(`mockInvoke: unknown command "${name}"`);
	}
}

/** A stand-in content hash for the mock canvas commands: equal text, equal hash. */
function mockSha(text: string): string {
	let h = 5381;
	for (let i = 0; i < text.length; i++) h = (h * 33) ^ text.charCodeAt(i);
	return (h >>> 0).toString(16);
}

/** How many shells the mock bridge has "spawned", for their ids. */
let mockShellSpawns = 0;

const mockListeners = new Map<string, Set<(payload: unknown) => void>>();

/**
 * Browser-only `listen`: registers the handler and lets a test fire the event.
 *
 * It used to return an unlisten function and drop the handler on the floor, so
 * no smoke test could reach behaviour an event drives — which is how M1's
 * "events wired" deliverable shipped with `sessions:changed` listened to by
 * nobody. Emitting is a *test* affordance, so the bridge is only published when
 * a fixture is installed; without one this behaves as it did.
 */
export async function mockListen<T>(
	name: string,
	handler: (payload: T) => void,
): Promise<UnlistenFn> {
	const wrapped = (payload: unknown) => handler(payload as T);
	const handlers = mockListeners.get(name) ?? new Set();
	handlers.add(wrapped);
	mockListeners.set(name, handlers);
	if (testFixture() && typeof window !== 'undefined') {
		window.__FACTORAI_EMIT__ = (event, payload) => {
			for (const fn of mockListeners.get(event) ?? []) fn(payload);
		};
	}
	return async () => {
		handlers.delete(wrapped);
	};
}
