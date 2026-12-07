# ADR-0136 — A host's agent session lives on the host

**Status.** Accepted (2026-12-07). Decided by an independent review of P3
(docs/research/remote-runtime/13-migration-roadmap.md) before the code was
written.

## Context

P2 gave a server that is a host (ADR-0132) shell tabs on its own core. P3 puts
agent sessions there: Claude Code or Codex running in the server's core, inside
herdr-core PTYs, surviving the app and the core. The app's projects are local
folders: `projects.real_path` is `UNIQUE`, and about 85 commands read the
project's folder from the local disk.

## Decision

1. **The project lives in the host core's database.** `project.add {path}` on
   the host's core adds it, with the same rule as the app's `add_project`
   (absolute path, an existing folder, idempotent by path); the code is shared
   in `qursor-core::services::workspace`. The local database does not change:
   no migration, and the local panels never see a remote path.
2. **The first slice is in Server mode.** A host row's menu has *New agent
   session…* (agent and folder) and *Sessions on this server…* (the host's
   live agents without a tab). The session opens as a server tab, where there
   are no file, git, search or intelligence panels; those panels' "not
   available on a remote host" state comes with remote projects in the
   Workspace sidebar, later.
3. **The tab finds its agent by its own key.** `terminal.spawn` takes an
   optional `clientKey`, stored as the `qursor.key` herdr label, so a tab finds
   its agent in `terminal.list` after the app or the core restarts.
4. **Closing an agent tab detaches it.** The session keeps running and is in
   *Sessions on this server…*. Ending it is a separate action with a
   confirmation, because it cannot be undone. Shell tabs still end on close.
5. **No credentials.** No profile on the host in this slice: the agent uses its
   normal folder on the server, and the human logs in inside the terminal with
   the CLI's own prompt. Qursor never reads, copies or forwards those files. A
   missing CLI is the spawn's own error, shown in the tab.
6. **Nothing restarts by itself.** An agent that ended (reboot, exit, idle
   suspension) shows *Resume* in its tab, which spawns the same session again.

## Consequences

- A host's projects are not in the Workspace sidebar yet, and a host's
  sessions are not in the local index or search.
- Idle suspension runs on a host core too, so an idle session can stop; *Resume*
  covers it.
- Deleting a host with live agent sessions needs a confirmation that names them.
