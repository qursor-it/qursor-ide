# ADR-0130 — Sessions can outlive the app (Windows)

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
inside a job that refuses it the core dies with the app. On every link the app
asks Windows whether the core's process is in any job (`IsProcessInJob`; a core
that broke away is in none): if it is, or the answer cannot be read, the quit
dialog does not offer "Leave them running" (a remembered `keep` asks) and says
why (issue #17). A job that does not kill on close only hides the option.

**The quit dialog** (amends ADR-0020: the trigger and the buttons). It opens when
agent sessions are live, working or not: `core.counts` gains `agents`, the
Agent-kind terminals. Shells and SSH tabs are not counted, but they follow the
answer: "Leave them running" keeps them in the core, "Stop all" ends them.
Buttons: **Leave them running**, **Stop all**, **Cancel**, and **Remember my
choice**, which saves `quit.sessions` (`ask` default, `keep`, `stop`; also in
Settings → Sessions). With `keep` or `stop` the dialog does not open. Counts the
app could not refresh ask with the stale sentence. The updater's restart dialog
opens on live agent sessions too; since plan 3 updating suspends the Claude
sessions (see "Updates"). The installer still stops the installed core
(`QURSOR_STOP_INSTALLED_CORE`). Its button reads "Update now".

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

## Updates

Plan 3 changes what an update costs (issue #23 holds what is left):

1. **Updating suspends everything it can.** There is no copy of the core per
   version and no second core: the core stops as before, but its Claude sessions
   come back with `--resume`.
2. **The turn in progress is lost.** The dialog says how many sessions are
   working ("N sessions are working and will be interrupted.") and offers
   "Later" or "Update now".
3. **Codex, OpenCode, shells and SSH stop as before.** Codex and OpenCode agent
   tabs come back as stopped tabs (F16) and start on click.
4. **It holds on every platform.** Resuming at focus does not depend on the
   system; the kill on macOS and Linux is today's (issue #12).

How it works: the app's `restart()` calls `core_suspend_all` (10 s timeout), which
sends the wire method `core.suspendAll`. The core marks every Claude agent
session suspended, whatever its status, waits up to 5 s for the processes to
exit, writes `suspended.json`, replies `{suspended, notSuspended}` (a session
that did not exit in time is stopped anyway and counted in `notSuspended`), flushes
the reply and exits. From the moment it starts, spawns are refused with Conflict
"qursor-core is stopping for an update", and the app does not resume tabs
while it updates. `restart()` runs once. If the suspend fails the update is not
installed and the core is handed back. If the install fails, the app calls
`core_resume_after_failed_update`: a fresh core starts and loads
`suspended.json`. A "Stop all" during an update is never undone (the stop reason
is Running, Updating or Quit).

With "Restore open tabs" off, the boot's `retainSuspended` forgets the
suspended sessions, so after an update they come back as stopped tabs, not
resuming ones.

Not done: a copy of the core per version (so the installer can replace the app
while a core runs), two cores per data directory with the old one draining, an
adapter for the previous protocol and additive-only migrations. They are plan
3b, issue #23.

## Consequences

Supersedes ADR-0005 and Q10 where they say every quit kills every PTY: it now
holds only for "Stop all" and for macOS and Linux. An update suspends the
Claude sessions and stops the rest; a copy per version is plan 3b
(issue #23). A slow client past 8 MiB is
closed and gets a snapshot when it comes back.

A session start queued with no renderer is delivered once, to the first
renderer that joins (issue #19, accepted). It is lost if that renderer drops
before it handles it, or if the last renderer leaves in the narrow window
between the core's renderer check and the emit. Nothing tells the agent:
`startSession` has already answered that the session was requested, and an
auto-approved delegation stays "starting" until its approval window (600 s)
passes, when `getDelegation` reports it declined.

The snapshot is the `vt100` screen, and these limits of it are accepted (issue
#18; a faithful one is issue #21):

- An app on the alternate screen comes back without the main grid and the
  history beneath it. This hits full-screen TUIs such as OpenCode; Claude Code
  writes inline and is unaffected.
- The scroll region, origin mode, the saved cursor and the character sets are
  not restored.
- The snapshot is built under the terminal's output lock, so that terminal's
  output waits for it: the worst case measured, a 4 MiB coloured snapshot, took
  a median 97 ms from attach to the last frame (specs/10 P9). It stays under
  the lock because the lock is what makes it exact against the output.

The window title is read by the core itself, not by `vt100`, which drops an OSC
title containing `;`.
