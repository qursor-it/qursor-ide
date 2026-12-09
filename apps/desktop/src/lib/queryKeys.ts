import type { SettingKey, AgentId } from '@factorai/types';

export const queryKeys = {
	projects: () => ['projects'] as const,
	/** The saved-server address book and its folders (F45). */
	servers: () => ['servers'] as const,
	/** A connected host's own projects (ADR-0136). */
	hostProjects: (serverId: string) => ['host-projects', serverId] as const,
	hostAgents: (serverId: string) => ['host-agents', serverId] as const,
	/** Whether the SSH vault is locked, and how it is keyed (ADR-0106). */
	vault: () => ['vault'] as const,
	openCodeGoKey: () => ['open-code-go-key'] as const,
	/** The sidebar's tree — groups and the projects in them, in order (ADR-0025).
	 *  Its own key rather than a `projects` variant: this one is the *arrangement*
	 *  and only the sidebar reads it, while `projects` is the flat membership list
	 *  that four other surfaces poll. Writing the arrangement invalidates this and
	 *  leaves those alone. */
	sidebar: () => ['sidebar'] as const,
	/** Folders an agent has worked in, for the import dialog. Separate from
	 *  `projects` because it comes from a different place — a walk of the store,
	 *  not the workspace table — and is read only while the dialog is open.
	 *  Without an agent it is the prefix, so an import invalidates both. */
	importCandidates: (agent?: AgentId) =>
		agent ? (['import-candidates', agent] as const) : (['import-candidates'] as const),
	sessions: (projectId: string) => ['sessions', projectId] as const,
	/** One project's routines (F22). Its own key rather than a `sessions`
	 *  variant: they are a different object with a different lifetime, and a
	 *  fire invalidates both for different reasons — the routine's "last run"
	 *  changed, and the project gained a session. */
	routines: (projectId: string) => ['routines', projectId] as const,
	session: (sessionId: string, offset: number, limit: number) =>
		['session', sessionId, offset, limit] as const,
	sessionTail: (sessionId: string, limit: number) => ['session-tail', sessionId, limit] as const,
	/** A session's running sub-agents (F23), polled while its terminal is live. */
	runningSubagents: (sessionId: string) => ['running-subagents', sessionId] as const,
	search: (query: string, projectId: string | null) => ['search', query, projectId] as const,
	/** One directory's listing in the file tree. Keyed by absolute path so
	 *  every expanded node caches independently. */
	dir: (path: string) => ['dir', path] as const,
	pathKind: (path: string) => ['pathKind', path] as const,
	/** One file's contents. Capped and uncapped reads are separate entries, so
	 *  "Show anyway" fetches rather than reusing the truncated body. */
	file: (path: string, uncapped: boolean) => ['file', path, uncapped ? 'full' : 'capped'] as const,
	/** One image's bytes. Its own namespace, not a `file` variant: the two come
	 *  from different commands and only one of them is ever right for a path. */
	image: (path: string) => ['image', path] as const,
	/** One PDF's bytes. Its own namespace for the same reason `image` is: the
	 *  path decides which command answers, and only one ever does. */
	pdf: (path: string) => ['pdf', path] as const,
	/** One media file's probe (F7, ADR-0057) — the verdict and the URL, never the
	 *  bytes. Its own namespace for the reason `image` and `pdf` have one, and
	 *  the entry a reopen must refetch: publishing the file is what makes that
	 *  URL fetchable. */
	media: (path: string) => ['media', path] as const,
	/** Whether `sops` can be driven at all (F27). No path in the key: the answer
	 *  is one per machine, the probe is cached in Rust for the run, and every
	 *  encrypted file asks the same question. */
	sopsStatus: () => ['sops-status'] as const,
	/** Whether pull requests can be shown for a repository root, and why not
	 *  (F31). One per checkout root: the answer depends on its `origin`. */
	ghStatus: (root: string) => ['gh-status', root] as const,
	/** The pull-request list of one repository in one state filter (F31). Keyed by
	 *  slug, not path: two checkouts of one repository share the answer. */
	ghPrs: (slug: string, filter: string) => ['gh-prs', slug, filter] as const,
	/** One pull request in full (F31). Polled while its detail is open. */
	ghPr: (slug: string, number: number) => ['gh-pr', slug, number] as const,
	/** What checking a pull request out would do (F31 P4). Read while the confirm
	 *  dialog is open and dropped after: it describes the disk right now. */
	ghPrCheckoutPlan: (root: string, number: number) =>
		['gh-pr-checkout-plan', root, number] as const,
	/** The inline review comments of a pull request (F31 P3). Refetched after a
	 *  review is published. */
	ghPrComments: (slug: string, number: number) => ['gh-pr-comments', slug, number] as const,
	/** A pull request's changed files (F31). **`head` is part of the key**, so a
	 *  force-push is a new entry rather than a stale one: files never expire for a
	 *  given head. */
	ghPrFiles: (root: string, number: number, head: string) =>
		['gh-pr-files', root, number, head] as const,
	/** One file at one commit of a pull request (F31). Content-addressed by SHA,
	 *  so it never goes stale. */
	ghBlob: (slug: string, sha: string, rel: string) => ['gh-blob', slug, sha, rel] as const,
	/** One side of one file of a pull request's diff (F31). Its own namespace
	 *  rather than `ghBlob`: the viewer knows the file by its absolute path and
	 *  learns the repository-relative one (and a rename's old one) only from the
	 *  files query, so the side is keyed by what the viewer has. Content-addressed
	 *  by `sha`, so it never goes stale. */
	ghPrSide: (root: string, number: number, sha: string, path: string) =>
		['gh-pr-side', root, number, sha, path] as const,
	/** Repository state for one project. **One key per project, shared by the
	 *  Changes tab and the tree's decorations** — they read the same poll, which
	 *  is why the interval follows the panel rather than the tab (Q20). */
	gitStatus: (projectPath: string) => ['git-status', projectPath] as const,
	/** Every checkout of a project's repository (F21). Its own namespace rather
	 *  than a `gitStatus` variant for the reason `gitGraph` is: it polls at 30s
	 *  and is read whether or not the panel is open, because the session header's
	 *  badge needs it too. */
	gitWorktrees: (projectPath: string) => ['git-worktrees', projectPath] as const,
	/** One file at one revision, for a diff side. */
	gitBlob: (path: string, rev: string) => ['git-blob', path, rev] as const,
	/** One page of the commit graph (F18). The page index is part of the key so
	 *  loaded pages stay cached independently, and its own namespace rather than
	 *  a `gitStatus` variant because the two poll at different cadences. */
	gitGraph: (projectPath: string, page: number) => ['git-graph', projectPath, page] as const,
	/** Branches, remotes, tags and stashes for the Git view (F35). Own namespace:
	 *  it is re-read after every write, unlike the 30s graph poll. */
	gitRefs: (projectPath: string) => ['git-refs', projectPath] as const,
	/** In-progress merge/rebase and its conflicted files (F35). */
	gitRepoState: (projectPath: string) => ['git-repo-state', projectPath] as const,
	/** One file's diff text for hunk staging (F35). */
	gitFilePatch: (projectPath: string, path: string, staged: boolean) =>
		['git-file-patch', projectPath, path, staged] as const,
	/** One commit's detail, for the pane below the graph. */
	gitCommit: (projectPath: string, sha: string) => ['git-commit', projectPath, sha] as const,
	/** One setting Rust reads (F11). Keyed by the setting so a second key does
	 *  not invalidate the first — and read only while the modal is open. */
	setting: (key: SettingKey) => ['setting', key] as const,
	/** Every Claude profile (F25). One key for the whole list rather than one per
	 *  profile: there are a handful of rows, every reader wants all of them, and
	 *  the default is a property *of the set* — promoting one changes two rows. */
	profiles: () => ['profiles'] as const,
	/** The release metadata shipped in the bundle (F29). No parameters: there is
	 *  one build, and it cannot change while the app is running — so this is
	 *  fetched once, cached forever, and read only while About is open. */
	buildInfo: () => ['build-info'] as const,
	/** Where an agent's binary is and what version it reports (F11, F30).
	 *  Invalidated when its override is saved, since the answer depends on it. */
	agentCli: (agent: AgentId) => ['agent-cli', agent] as const,
	/** A project's canvas files (F44). */
	canvases: (projectId: string) => ['canvases', projectId] as const,
	canvasSession: (projectId: string, relPath: string) =>
		['canvasSession', projectId, relPath] as const,
	canvasOrigins: (projectId: string) => ['canvasOrigins', projectId] as const,
	delegations: (projectId: string) => ['delegations', projectId] as const,
	handoffOrigin: (sessionId: string) => ['handoffOrigin', sessionId] as const,
	/** Whether Project Intelligence is on, and whether its provider can run
	 *  (F33). One per app: the switch is global. */
	intelligenceStatus: () => ['intelligence-status'] as const,
	/** A project's most recent analysis run with its signals (F33). Without a
	 *  project it is the prefix, so turning the switch off drops every one. */
	intelligenceRun: (projectId?: string) =>
		projectId ? (['intelligence-run', projectId] as const) : (['intelligence-run'] as const),
	/** A project's improvement candidates (F33). A prefix without a project, for
	 *  the same reason. */
	improvements: (projectId?: string) =>
		projectId ? (['improvements', projectId] as const) : (['improvements'] as const),
	/** What an analysis would read and send (F33). **Its own root**, and never
	 *  under the two above: a refetch changes the signals and the hash a consent
	 *  was given for, so no invalidation aimed at a project's results may sweep it
	 *  up. It is refetched only by a person asking for a new preview. */
	intelligencePreview: (projectId: string, sessionLimit: number) =>
		['intelligence-preview', projectId, sessionLimit] as const,
	/** A change prepared for review (F33): the diff and the text a Save would
	 *  write. Its own root for the preview's reason - it describes the file *now*,
	 *  so a candidate's invalidation must not swap it under a reader. */
	intelligencePrepared: (
		candidateId: string,
		kind: 'instruction' | 'revert',
		allowDuplicate: boolean,
	) => ['intelligence-prepared', candidateId, kind, allowDuplicate] as const,
	/** One session's tokens and estimated cost (usage monitor), for the status
	 *  bar. Polled while that session is in front. */
	sessionUsage: (sessionId: string) => ['sessionUsage', sessionId] as const,
	sessionPlan: (sessionId: string, status: string) => ['sessionPlan', sessionId, status] as const,
};
