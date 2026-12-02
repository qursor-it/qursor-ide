# ADR-0129 — Sessions can outlive the app (Windows)

## Context

ADR-0127 moved the terminals into `qursor-core`, but kept ADR-0005's rule: the
app closing, being killed or updating still ended every session, because the
core watched its parent and gave the last client 10 s. The point of the core was
that an agent mid-task does not die with a window. The design is
`docs/superpowers/specs/2026-11-26-local-core-design.md`, with the choices and
rulings of plan 2 in § "Esiti del piano 2". A core with sessions and no window
is the "forgotten agents" state, so it needs something that says it is there.

## Decision

**Windows only.** The tray already exists there, and suspending is Windows only
until #12. On macOS and Linux the quit dialog has only "Stop all" and everything
below that is about the core's lifetime is unchanged (issue #16).

**Core lifecycle on Windows.** No parent watch: the app no longer passes
`--parent-pid`. The core exits `IDLE_EXIT` (30 s) after it has no client and no
live PTY; a suspended session is not live, an open footer shell or SSH tab is.
So a shell left open keeps the core up, and the tray "active", until it exits or
"Stop all". Only "Stop all" (`core.shutdown`)
kills live terminals. The app starts the core with `CREATE_BREAKAWAY_FROM_JOB`;
inside a job that refuses it the core dies with the app (issue #17).

**The quit dialog** (amends ADR-0020: the trigger and the buttons). It opens when
agent sessions are live, working or not: `core.counts` gains `agents`, the
Agent-kind terminals. Shells and SSH tabs are not counted, but they follow the
answer: "Leave them running" keeps them in the core, "Stop all" ends them.
Buttons: **Leave them running**, **Stop all**, **Cancel**, and **Remember my
choice**, which saves `quit.sessions` (`ask` default, `keep`, `stop`; also in
Settings → Sessions). With `keep` or `stop` the dialog does not open. Counts the
app could not refresh ask with the stale sentence. The updater's restart dialog
opens on live agent sessions too and says that updating stops all sessions: the
installer stops the installed core (`QURSOR_STOP_INSTALLED_CORE`). Its button
reads "Stop all & restart".

**The tray** (feature `tray`, built with `build-core.mjs --bundle`) shows "N
active · M suspended" and the menu "Open Qursor IDE" and "Stop all and quit".
The core shows it while it has live sessions with no app, and not before a
first client joined or 10 s passed, so it does not flash at start. `pnpm dev` builds the
core without `tray`, so checking "Leave them running" in a real window needs a
`--bundle` build (or `cargo build -p qursor-core --features tray`).

**Reattach.** `terminal.attach {snapshot: true}` sends the screen as binary
frames 4 `SnapshotBegin`, 5 `SnapshotData` (at most 64 KiB) and 6 `SnapshotEnd`
before any `Output` for the slot. The core feeds each PTY's output into a
headless `vt100` screen with 5,000 rows of scrollback. Attach and snapshot run
under the terminal's screen lock, the lock the output flush also takes, so the
snapshot holds exactly what was already sent and no revision numbers are needed
(order: screen, clients, slots). A snapshot attach on a slot the connection
already holds is rejected. The renderer writes the snapshot into a new xterm
from the pool (P1: no pooled xterm is destroyed or recreated). A snapshot is
capped at 4 MiB (`SNAPSHOT_MAX`, half of the 8 MiB a client may have queued): past
it the oldest history rows are dropped and the rest starts with an SGR reset
(specs/10 P9: a full history coloured cell by cell is 19 MiB). A socket
reconnect without a reload does not ask for another. `protocolVersion` stays 1.

**With no app connected,** session starts, policy confirmations and pending
delegations wait in the core, and the first renderer to join gets them again
(delegations as `AgentSessionStart`, deduplicated by `delegationId`); the agent's
own wait stays at 600 s and then refuses, as before. `openFile` fails with no
editor. The vault relocks when the last app disconnects (amends ADR-0106: its
key was never meant to stay open with nobody present). The suspended set is saved
in `core/suspended.json` and read at start, so suspended tabs resume at focus
even if the core exited meanwhile. At boot and on each tab close the renderer
sends its open tabs (`terminal.retainSuspended`) and the core forgets every
other suspended session, so a closed tab's session does not linger in the file
and in the tray's count. With "Restore open tabs" off, the boot `terminal.retainSuspended` call forgets
every suspended session (they come back as ordinary stopped tabs only if their
tab exists). Adopting a live session opens no tab (F22).

## Consequences

Supersedes ADR-0005 and Q10 where they say every quit kills every PTY: it now
holds only for "Stop all", for an update and for macOS and Linux. Updating costs
the live sessions; a copy per version is plan 3. A slow client past 8 MiB is
closed and gets a snapshot when it comes back. The snapshot is the vt100 screen:
an alternate-screen app shows only that screen, and scroll regions, origin mode
and the saved cursor are not restored (issue #18). A session started by the CLI
with no app shows in the tray only at the next event.
