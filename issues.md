# Issues

Issue tracker of this repo, kept here instead of GitHub. One section per issue:
the number never changes or gets reused; a closed issue stays in the file with its
state and the commit or reason that closed it.

To open one: add a section at the end with the next number, `State: open`, a
label and the date. To close one: set `State: closed (<commit or reason>, <date>)`
and tick its boxes.

Labels: `bug`, `enhancement`, `test`, `docs`, `chore`.

---

## #1 test: find the cause of the 12 e2e failures that predate qursor-core

**State:** closed (0b41382, b87a6bb, cae19ac, 2026-11-30) · **Labels:** `test` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

`pnpm e2e` fails the same 12 tests on `develop` (b5cb196), `feat/opencode` @ 79154e9 and after the qursor-core merge (ae73373), so plan 1 did not cause them — but nobody knows what does, and a new regression can hide among them.

Failing: `file-links` ×5, `shell-footer` ×2, `spawn-failure` ×1, `terminal-copy` ×3, `terminal-grid` ×1 (Windows 11).

- [x] Find the cause of each group (timeouts vs. real assertion failures).
- [x] Fix, or mark with an issue link if it is environment-only.

Causes: on a Windows host the smoke lane's user agent said Windows, so the terminal went to the WebGL renderer and drew no `.xterm-rows` (user agent pinned to Linux; the suite no longer exercises `isWindows()` branches); the mock core dropped output fired before a pane attached; `shell-footer` had an ambiguous `Terminal` locator and a one-second time window.

---

## #2 Quit guard: ask when qursor-core is unreachable and sessions are live

**State:** closed (6b2b22f, 2026-11-30) · **Labels:** `enhancement` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

Quit guard (`apps/desktop/src-tauri/src/lib.rs`, `CloseRequested`): it waits up to 1 s for a link to qursor-core and fresh counts, then decides on the **last counts heard**. If the link is down at quit, the re-link misses the 1 s window, and an agent started working while the link was down, the app closes without asking (ADR-0020). Kill-on-quit still holds through `--parent-pid` (ADR-0005).

Asking with `workingCount = 0` would break the dialog's contract and its sentence. Proposal: a variant of the dialog for "qursor-core is not answering and N sessions are live", shown when the core is unreachable and the last counts show live sessions.

---

## #3 test: shutdown_during_a_start depends on the core starting slower than 50 ms

**State:** closed (d76cadb, 2026-12-04) · **Labels:** `test` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

`apps/desktop/src-tauri/tests/core_link.rs` (~line 256, `shutdown_during_a_start`): the test shuts down 50 ms after starting `link()` and expects `link()` to fail. On a runner where qursor-core starts in under 50 ms, `link()` returns `Ok` before the shutdown and the test fails even though the fix (stopped flag under the link lock, `core_link.rs` ~574) is correct.

Make it deterministic: e.g. hold the start at a known point (a hook or a slow fake binary) instead of sleeping.

Done: the test holds the data folder's `core.lock` itself, so every core `ensure` starts exits 3; it waits for one in `core.log`, shuts down, then lets the lock go, and expects the "stopped for the quit" error.

---

## #4 Re-link callback reads focus through the main thread and can stall a quit

**State:** closed (6b2b22f, 2026-11-30) · **Labels:** `bug` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

`apps/desktop/src-tauri/src/lib.rs` setup: the `keep_linked` callback calls `window.is_focused()` on every re-link, which waits for the main thread. If a re-link lands while the quit guard holds the main thread in `block_on` (up to 1 s), the callback waits for it; with a single runtime worker (1-CPU machine) this could stall the quit.

Fix: keep focus in a flag updated by `WindowEvent::Focused` and read the flag in the callback.

---

## #5 Renderer: tell a lost core connection from a refusal; gate footer shells on adoption

**State:** closed (d1d2c12, 2026-12-04) · **Labels:** `bug` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

Two related renderer gaps left by plan 1:

- `apps/desktop/src/routes/__root.tsx` (~109): `liveAdopted` resolves even when the boot `terminal.list` fails. A retry is not safe today because `apps/desktop/src/lib/core/client.ts` rejects both "connection lost" (`lost()`) and "refused" (`fail()`) with `kind: 'Process'`, so a retry could loop forever on a permanent refusal.
- Footer-shell spawns are not gated on `liveAdopted`.

- [x] Give the client distinct error kinds for lost vs. refused.
- [x] Retry the boot list on "lost" only; gate footer-shell spawns on adoption.

Done: a lost connection rejects with `Disconnected` (renderer-only kind), a refusal or another protocol with `Process`; a core `Process` answer is no longer taken for a lost connection. The boot `terminal.list` is asked again on `Disconnected` only, and `ensureShell` waits for `liveAdopted`.

---

## #6 qursor-core: minor follow-ups from the plan-1 reviews

**State:** open · **Labels:** `chore` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

Minor items deferred from the plan-1 reviews (none blocks; each is small):

- [ ] `crates/qursor-core/src/services/ssh/sftp.rs` uses `Handle::current().block_on` (≈6 sites). Fine today (callers run under `spawn_blocking`), but same hazard class as the `tokio::spawn`-from-plain-thread bug fixed in plan 1: pass a `Handle`.
- [ ] Per-connection slots and `UiState` visible sets are not pruned for exited terminals.
- [ ] `client.ts` `terminalWrite` by id silently drops and leaks a server slot when the terminal is not attached (one caller, AgentPane Ctrl+C; the `.catch(() => {})` predates plan 1). Make it explicit.
- [ ] Two `attach()` on the same terminal overwrite `bySlot` (no path does it today).
- [ ] No test that `spawned` is cleared on `lost()` and consumed on attach.
- [ ] The `sessions` functions moved into qursor-core are still tested only in the app suite: move the tests.
- [ ] `a_core_on_its_way_out_is_waited_for` (`tests/core_link.rs`) does not prove the LockHeld branch ran.
- [ ] Baseline/throughput tests hard-code `/bin/cat` on POSIX.

---

## #7 qursor-core: verify macOS/Linux, POSIX tests and a real install/upgrade

**State:** open · **Labels:** `test` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

Plan 1 (qursor-core sidecar, ADR-0127) was built and tested only on Windows 11. Never run:

- [ ] macOS/Linux build of `qursor-core` and the app; `.github/workflows` has only `windows-release.yml`.
- [ ] POSIX branches of `crates/qursor-core/tests/pty_throughput.rs` and the `baseline_*` tests; P9 in `specs/10-performance.md` is Windows-only.
- [ ] Unix-only tests (e.g. the SSH tab/reaper tests, which need sshd).
- [ ] A real install and upgrade: NSIS hook that stops a running `qursor-core.exe`, `core_suspend_all` before the updater restart.
- [ ] In the real window: the quit dialog after a dropped core link, focus re-sent after a re-link.

---

## #8 docs: specs describe a release pipeline the fork does not have

**State:** open · **Labels:** `docs` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

Spec text describes a release pipeline this fork does not have (only `windows-release.yml` exists; no `release.yml`, `promote.yml`, alpha channel or universal macOS build):

- [ ] `specs/00-overview.md` ~56-65 (alphas from green `main`, `promote.yml`).
- [ ] `specs/05-features.md` ~2858 (Stable/Alpha channel table) and ~6845 (`release.yml` build-info step).
- [ ] `specs/10-performance.md` ~22 and ~1102 (`release.yml`, PERF-28 universal macOS build).

Rewrite to what the fork actually ships, or mark as upstream-only.


---

## #9 test: nothing runs the usage poller or the window close the way a release build does

**State:** closed (032956c, a46a760, 2026-12-04) · **Labels:** `test` · **Opened:** 2026-11-30 · **From:** crash fixed in 26a5719

Two `tokio::time::timeout` calls were built as the argument of `block_on`, on threads with no runtime (`services/usage/poller.rs` `go_step`, the `CloseRequested` handler in `lib.rs`). Creating the timer there panics, and `panic = "abort"` turned it into an app crash ~60 s after launch (the poller's second tick, the first with the core ready) and on every window close. The full gate was green:

- `guarded()` in the poller catches the panic with `catch_unwind` in debug and test builds and only logs it, so a test would have passed anyway.
- No test drives `go_step` with a linked core, nor the close handler at all.

- [x] A test that runs `go_step` on a plain thread against a real core (like `tests/core_link.rs`) and fails on a panic instead of logging it.
- [x] A test (or the smoke harness on Windows) that closes the window with a live core and checks the process exits cleanly.
- [x] Look for other `block_on(<future built outside>)` sites; consider a clippy lint or a grep in the gate. None found (2026-11-30).

Done: the close handler's work apart from the window is `close_requested` (`lib.rs`), which `tests/release_path.rs` runs on a plain thread against a real core and checks the core exits; `no_timer_is_built_outside_block_on` there scans the app and core sources for `block_on(tokio::time::timeout(` / `block_on(tokio::time::sleep(`.

---

## #10 Idle agent sessions keep a `claude` process alive forever

**State:** closed (branch `feat/session-suspend`, ADR-0128, 2026-12-01; Windows only until #12) · **Labels:** `enhancement` · **Opened:** 2026-11-30 · **From:** a colleague's report (21 live `claude.exe`, 18 idle for 2–19 days, ~4.5 GB)

Every open session tab is a live agent process with its own MCP server and helpers (`uvx`, shells). There is no inactivity timeout (only `GRACE`, `PARENT_POLL`, `SSH_REAP` in `crates/qursor-core/src/server/mod.rs:42-48`), so an app left open for weeks with many tabs holds them all. They are not orphans: tab close and quit kill the whole tree (Job Object, `terminal.rs:428-457`, `673-688`, `2619-2643`).

**Cost of suspending, measured 2026-11-30** (release qursor-core, ConPTY + factorai MCP + the user's MCP servers, Claude Code 2.1.332, Windows 11, 3 runs each):

| Case | First byte | Input box ready | Screen settled |
|---|---|---|---|
| New session (no transcript) | ~210 ms | ~1.5 s | ~1.5 s |
| Resume, 486 KB transcript | ~235 ms | ~1.7 s | ~1.7 s |
| Resume, 6 MB transcript | ~255 ms | ~2.2 s | ~2.8 s |

- Resume is almost the CLI's fixed start-up (~1.5 s); the transcript adds 0.2–0.7 s even at 6 MB.
- Tokens: nothing extra. The prompt cache lives minutes, so after 15 idle minutes the next message re-reads the context whether the process stayed alive or not; `--resume` makes no API call until a message is sent.
- Lost on suspend: only what lives inside the process (background commands the agent started, MCP server state). Conversation, files and permissions stay.
- Saved: ~200–250 MB per idle session (`claude` + its MCP servers).
- Side effect: the CLI appends metadata lines (`tools-used`, `derived-from`, `session-owner`, ~300 B) to the transcript on every resume/exit, even with no message. This is also what touches every transcript in the same minute when all tabs restore or close together (the colleague's point f): not qursor, which never writes `.jsonl`.

**Design**, to spec before building (touches UX and plan 2, survival):
- [x] A session is idle when it has had no input and no output for N minutes (default 15, configurable, can be off), is not `working`, is not waiting for a permission, and has no background work: the last `Stop` hook listed no `background_tasks` and no `session_crons` (the process tree is not inspected).
- [x] Suspend: kill the tree, keep the tab and its last screen, badge it "suspended".
- [x] Resume on focus, not on the next message: selecting the tab respawns `--resume <id>` at once; the badge reads "resuming…" for the ~1.5–2.2 s, and keystrokes typed meanwhile are held and delivered when the CLI is ready. No hover pre-warm: the measured time does not need it.
- [x] Decide how it interacts with sessions kept running after the app closes (plan 2).

Done: the core suspends a finished Claude session idle for `sessionSuspendMinutes` (hook-based, never with an open request) and its tab resumes with `--resume` when shown.

---

## #11 The core spawns a session id that is already live

**State:** closed (b383514, 64e41ea, 2026-12-04) · **Labels:** `bug` · **Opened:** 2026-11-30 · **From:** a colleague's report (the same session open twice via `--resume`)

`TerminalManager::spawn` (`crates/qursor-core/src/services/terminal.rs:1754` → `spawn_inner` 1931) never checks whether a live terminal already holds the session id; `session_flag` (3019-3027) picks `--resume` from the transcript only. The renderer dedupes within one window (`Terminal.tsx:389`, adoption at `:1121`), which covers today's single window, not a race or a second client.

- [x] In the core: a spawn for a session id that is live returns the existing terminal (or a `Conflict` error) instead of a second process. Test it.
- [x] Note, not fixable in one core: two app instances with separate data folders (dev build `it.qursor.ide-dev` and the installed one) run two cores that read the same `~/.claude` transcripts, so both can resume one session. At least warn about it (e.g. a lock per session id under `~/.claude` or the data folder).

Done: the note is a notice, not a lock. On boot the app reads the other identifier's `core/core.json` beside its own data folder and, if that pid is alive, shows a toast once per app run: "Another Qursor IDE (dev build|installed) is running. Opening the same session in both can resume it twice."

---

## #12 On macOS/Linux, killing a session leaves its grandchildren running

**State:** open · **Labels:** `bug` · **Opened:** 2026-11-30 · **From:** lifecycle review of a colleague's report

On Windows a session's whole tree dies with its Job Object. On POSIX, `TerminalHandle::kill_process_tree` (`crates/qursor-core/src/services/terminal.rs:673-688`) calls only `killer.kill()` on the root. portable-pty makes the child a session leader (`setsid`), but nothing signals the group, so MCP servers (`uvx`), tool shells and other grandchildren can outlive the session.

- [ ] Kill the process group (`killpg(pgid, SIGTERM)`, then `SIGKILL` after a grace) on tab close, `kill_all` and `Drop`.
- [ ] A Unix test: a session that starts a grandchild (`sh -c 'sleep 1000 & wait'`) leaves no process after kill.

---

## #13 `numeric_setting` turns a SQL error into the default

**State:** closed (8fa4d6d, 2026-12-03) · **Labels:** `bug` · **Opened:** 2026-12-01 · **From:** review of the session suspend work (ADR-0128)

`numeric_setting` (`crates/qursor-core/src/services/routines.rs` ~:755) reads with `settings::get(...).ok()`, so a failing query reads as "unset" and returns the default. Owner rule: no default hides an error. Routines use it, and now the suspend tick too (`sessionSuspendMinutes`).

- [x] Return the error (or log it and skip the pass) instead of the default; keep the default only for a missing row.
- [x] A test with a failing settings read.

Closed: `numeric_setting` returns `AppResult<i64>`; the default stays for a missing row and for a value that is not a whole number. The routine tick and the suspend tick log the error and skip the pass, the catch-up sweep emits nothing, and Run now reports it as a failure.

---

## #14 `/clear` gives a Claude tab a new session id the tab never adopts

**State:** closed (731373c and its review fix after it on `fix/issues-13-15`, 2026-12-03) · **Labels:** `bug` · **Opened:** 2026-12-01 · **From:** final review of the session suspend work (ADR-0128), confirmed on Claude Code 2.1.333

After `/clear` the CLI continues under a new session id: later hook payloads carry it (seen 31936665 -> 3bb861d8). The tab and the core keep the id it was spawned with, so a restart (F16) or a resume brings back the pre-clear conversation. Since ADR-0128 such a tab is never suspended (`HookState::session_moved`), which avoids the wrong resume but leaves the process alive.

- [x] Adopt the hook's `session_id` as the terminal's id, through the path Codex already uses (`adopt_session` in `crates/qursor-core/src/services/terminal.rs`, `SessionAdoptedEvent` to the renderer).
- [x] Then let a `/clear`-ed session be suspended again (drop the `session_moved` blocker or reset it on adoption). Test both.

Closed: a hook under an id other than the session's current one adopts it, once per `/clear`; the event's `provisional` is the id the session had until then, which is what the renderer's rebind and the delegations (now matched on their current child and parent ids) know it by. `session_moved` is gone, so a cleared session is suspended and resumed under its new id. Only `Stop` and `UserPromptSubmit` adopt (a subagent's hooks may carry its own id), and after an adoption a spawn or a mention matches only the current id, so opening the pre-clear conversation resumes it in a new tab. Stores keyed by session id other than delegations and the suspended set are not re-keyed: #22.

---

## #15 Session resume: polish leftovers

**State:** closed (2cde43a, 5b354f3, 979a913, 9c7df32, 3741da8, 61c61ec, 0b30c99 on `fix/issues-13-15`, 2026-12-03) · **Labels:** `enhancement` · **Opened:** 2026-12-01 · **From:** reviews of the session suspend renderer work (ADR-0128, `resumeSuspended` in `apps/desktop/src/components/terminal/Terminal.tsx`)

- [x] The swap at the first output may show a blank frame before the CLI redraws.
- [x] The old screen is not refit when the window resizes during a resume.
- [x] A remount mid-resume focuses the hidden xterm, so the visible one has no caret.
- [x] A suspended tab with no xterm after a renderer reload spawns on mount even if the window is unfocused.
- [x] A new terminal that exits before any output leaves the old screen under "Resuming…" until restart or close.
- [x] Paste, IME and `pressKey` into the new screen do not end the key hold (only matters when the first `✳` was missed).

Closed: the swap waits for a visible row with a non-blank character on it (2cde43a). An exit before the new screen drew ends the resume and leaves the old screen on under a stopped tab (5b354f3). A paste, an IME's text, a quick reply, a message sent to the session and dropped paths end the hold; xterm's own replies still do not (979a913). The pane's resize observer fits the old screen too (9c7df32). A remount focuses the old screen, and coming back from the project route moves it into the new pane with the new terminal, where it used to stay behind in the unmounted one (3741da8); the swap then shows the new screen in whichever pane the two are in (61c61ec). A suspended tab's first mount spawns only with the window focused (0b30c99); `windowFocused` still starts `true`, so a reload in a window that is already unfocused passes the gate until the next blur. Not covered: an exit the core reports before its spawn reply (the waiter thread can win that race) would still leave a live-looking tab, on any spawn, not only a resume.

## #16 Plan 2b: sessions outlive the app on macOS and Linux too

**State:** open · **Labels:** `enhancement` · **Opened:** 2026-12-02 · **From:** plan 2 (`docs/superpowers/plans/2026-12-02-local-core-2-survival.md`), which ships survival on Windows only (choice 1)

Plan 2 keeps sessions running after the app closes only on Windows, where the tray already exists. On macOS and Linux the app still stops every session when it quits. Roughly 3–4 tasks, and each needs a real Mac and a real Linux machine to verify.

- [ ] Fix #12 first: kill the whole process group on Unix, so "Stop all" from the tray leaves no orphaned MCP servers. This also unblocks session suspend on these platforms.
- [ ] macOS tray: `tray-icon` must run on the main thread with the macOS event loop, so the core's startup has to move its server off the main thread.
- [ ] Linux tray: needs GTK and an app-indicator library as package dependencies. GNOME shows no tray without an extension, so offer "Leave them running" only where a tray can be shown, or warn some other way: the "forgotten agents" rule forbids sessions left running with nothing saying so.
- [ ] Drop the Windows-only gates from plan 2: the quit dialog's "Leave them running", the core lifecycle (`keep_alive`) and the app no longer passing `--parent-pid`.
- [ ] Manual QA on macOS and Linux: quit with "Leave them running", reopen from the tray, the tab comes back with its screen.

## #17 On Windows, a core started inside a job that refuses breakaway dies with the app

**State:** closed (a22d79f, cc9cd9f, 83af3d7, 2026-12-03) · **Labels:** `bug` · **Opened:** 2026-12-02 · **From:** review of plan 2 task 9 (`detached_spawn` in `apps/desktop/src-tauri/src/core_link.rs`)

When the app runs inside a job that refuses `CREATE_BREAKAWAY_FROM_JOB` (a terminal or an IDE that launches it), the core is started without breakaway and shares the app's job. If that job kills on close, quitting with "Leave them running" kills every session with nothing saying so, which the "forgotten agents" rule forbids. Today only a `warn!` is logged.

- [x] The app records that the core could not break away.
- [x] The quit dialog hides "Leave them running", or warns, when it was recorded.

Closed: on every link the app asks whether the core's process is in any job (`IsProcessInJob`; an unreadable answer counts as yes); then the quit decision offers no keep and a remembered `keep` asks, and the dialog follows Rust's `keepSupported` (no longer `isWindows()`) with a note that sessions can't outlive the app while the core runs inside its launcher's job. Settings → Sessions may still offer Keep; the dialog then falls back to Ask.

## #18 Screen snapshot: what the vt100 screen does not restore

**State:** closed (fixed on `fix/issues-17-20`; the rest accepted in ADR-0130, 2026-12-03) · **Labels:** `enhancement` · **Opened:** 2026-12-02 · **From:** reviews of plan 2 tasks 1 and 2 (ADR-0130, `services/screen.rs`)

- [x] An app on the alternate screen: the snapshot has only that screen, not the main grid or the history under it (a `vt100` limit). Accepted: ADR-0130 § Consequences; a faithful snapshot is #21.
- [x] Scroll region, origin mode, the saved cursor and the character sets are not restored. Accepted: ADR-0130 § Consequences.
- [x] An OSC title containing `;` is lost (`vt100`).
- [x] No test for a soft wrap across the history boundary, or after a clear.
- [x] The snapshot is built on a tokio worker under a `parking_lot` lock (P9): move it off the lock if a large screen delays output. Accepted: median 97 ms for 4 MiB, and the lock makes it exact (ADR-0130 § Consequences).

Closed: the core reads the OSC 0/2 title itself (bounded at 4 KiB, across `feed` calls), and tests cover a soft wrap across the history boundary and a clear (`ESC[2J`, `ESC[3J`). The alternate screen, the unrestored modes and the snapshot under the output lock (median 97 ms for 4 MiB, kept: the lock makes it exact) are accepted limits in ADR-0130 § Consequences; a faithful snapshot is #21.

## #19 Core with no client: attach and queue edge cases

**State:** closed (ba9b37d..e913cff on `fix/issues-17-20`; the at-most-once starts accepted in ADR-0130, the tray's open menu in `tray.rs`, 2026-12-03) · **Labels:** `bug` · **Opened:** 2026-12-02 · **From:** reviews of plan 2 tasks 3 to 8

- [x] Plain `Output` for a slot that is not attached after a spawn or a plain attach is dropped (older than plan 2).
- [x] A dispose during an in-flight attach plus a queued second attach of the same terminal: the first continuation detaches the shared slot and the new pane gets no output (older than plan 2).
- [x] Queued session starts are at-most-once: lost if the joining renderer drops before flushing, and a start can miss the queue if the last renderer leaves between `drop(clients)` and the emit. Accepted: ADR-0130 § Consequences.
- [x] `getOpenEditors` with no client is unchanged (design 5b).
- [x] Stale confirm cards after a reconnect: confirms that ended while the socket was down stay shown.
- [x] A renderer joining as the human approves can show again a delegation dialog that is dead (approve then errors).
- [x] Tray: a message posted while the menu is open waits for it to close; a setup failure is reported as Ok and warns on each update; the label can lag up to 30 s; a CLI spawn with no app does not show the tray until another event. Accepted: the wait on the open menu, documented in `tray.rs`.
- [x] `suspended.json` entries of closed tabs are never pruned (already fixed by `terminal.retainSuspended`, plan 2 final fix); `services/terminal.rs` calls `server::record::write_json` (layering).

Closed: the client holds output for a slot not bound yet (1 MiB in all, a snapshot apart: the core caps it) and writes it when the slot is bound, and a disposed pane leaves the slot to another attach of the same terminal. `getOpenEditors` with no renderer fails like `openFile`. On each (re)connect the renderer drops its confirm cards and delegation dialogs before the core announces the waiting ones again, and a decision on a delegation no longer waiting (now a `Conflict`) says "This request was already handled". The tray's setup failure fails `Tray::start`, and a terminal leaves the count before its exit is announced, and every spawn refreshes the tray. The atomic JSON write moved to `crate::fs_atomic`. The at-most-once starts and the tray waiting on its open menu are accepted.

## #20 Plan 2 tests not run on Unix

**State:** open · **Labels:** `test` · **Opened:** 2026-12-02 · **From:** reviews of plan 2 tasks 2, 4, 7 and 8 (no Unix machine or CI)

- [ ] The `seq` path of `attach_with_snapshot_has_no_gap_or_duplicate_under_load`.
- [ ] The non-Windows lifecycle paths and the join race test of the idle exit.
- [x] Tests for the vault staying unlocked while an app remains and the `STARTS_KEPT` expiry; the duplicated server test harness stays (in-process vs over the socket) and says why.
- [x] Tests for `suspended.json` missing, and unreadable with a non-NotFound error.
- [x] `Idle::ExitAfter` no longer carries a payload.

The two open items need a Linux/macOS run (no machine, no CI).

## #21 Consider alacritty_terminal for a faithful snapshot

**State:** open · **Labels:** `enhancement` · **Opened:** 2026-12-03 · **From:** #18 (ADR-0130 § Consequences)

The `vt100` screen behind the reattach snapshot cannot give back an app on the alternate screen with the main grid and history beneath it (full-screen TUIs such as OpenCode), nor the scroll region, origin mode, saved cursor and character sets. `alacritty_terminal` keeps both grids and that mode state.

- [ ] Benchmark it first, like plan 2 Task 1 did for `vt100`: throughput of a fed PTY and memory per terminal at `SCROLLBACK` rows.
- [ ] Weigh the costs: a serializer of our own (it has no `contents_formatted`), a 0.x API that changes between releases, a heavier dependency.
- [ ] If it wins: swap `services/screen.rs` behind the same `feed`/`resize`/`snapshot`, keeping the `SNAPSHOT_MAX` cap and the existing snapshot tests.

## #22 Session-keyed stores are not re-keyed on adoption

**State:** closed (e422c26, 2026-12-04; the two "documented, not fixed" items stay as they are) · **Labels:** `bug` · **Opened:** 2026-12-03 · **From:** review of #14 (a Claude session adopts the id its hooks name after `/clear`)

An adoption (Codex and OpenCode once, Claude on every `/clear`, #14) moves the tab, the renderer's stores, the delegations and the suspended set to the new id. Two stores keyed by session id stay on the old one:

- [x] `session_routines` (`crates/qursor-core/src/services/routines.rs`): a routine session that runs `/clear` and is then suspended and resumed comes back under the new id, which has no row. It escapes the routine cap (`running_count`) and the "previous run still running" guard, and its tab loses the routine origin icon.
- [x] The worktree store (`WorktreeStore`, `session:worktree`): the checkout recorded for the old id is not found for the new one after a resume or a restart.

Done: a tap on the adoption (`with_adopted_tap`, wired in `server/wiring.rs`) moves the `session_routines` row and `routines.last_session_id` to the adopted id, and copies the `session_worktrees` row (the running PTY's bridge still answers under the spawn id, and the pre-`/clear` conversation ran in that checkout too). A worktree signal after a `/clear` is still recorded under the spawn id only, like the checks below.

Also from the same review (documented, not fixed):

- [ ] After a Claude `/clear`, opening the pre-clear conversation starts a second terminal whose spawn id is the old PTY's spawn id. Checks keyed by the spawn id (`signal_session`, `can_start_delegate`, the tools server's author check, `suspend_idle`'s `in_delegation`) see both terminals. This matters only when the cleared session was in a delegation.
- [ ] `live_session_ids` (`crates/qursor-core/src/services/terminal.rs`) keeps reporting the spawn id while the session runs under another id: deleting the pre-clear transcript is refused as live, the indexer's reap and Project Intelligence treat it as running. The UI does not mark it running: the renderer's running state comes from `terminal.list` (current ids) and its own store, not from this set.

## #23 Plan 3b: update while sessions keep running

**State:** open · **Labels:** `enhancement` · **Opened:** 2026-12-04 · **From:** plan 3 (ADR-0130, "Updates")

Plan 3 makes an update suspend the Claude sessions; their running turn is lost and Codex, OpenCode, shells and SSH stop. Keeping every session alive across an update needs what the local-core design (§6) describes:

- [ ] A copy of the core per version, so the installer can replace the app while a core still runs (today the installer stops the installed core).
- [ ] Two cores per data directory: the old one drains (no new sessions) and exits with its last session; the new one takes the new sessions. The app shows the sessions of both.
- [ ] An adapter for the previous protocol with only the operations on existing sessions: list, attach with snapshot, input, resize, stop.
- [ ] Additive-only DB migrations (new columns and tables with defaults), so the old core keeps writing while the new app migrates. Past migrations 0004, 0007, 0011, 0012, 0018 and 0020 were destructive, so the rule starts from now; a destructive one needs no old core alive.

## #24 client.test.ts times out under the full desktop suite

**State:** open · **Labels:** `test` · **Opened:** 2026-12-04 · **From:** the issues batch (#3, #5, #9, #11, #22)

`pnpm --filter @factorai/desktop test` fails 1-3 tests in `apps/desktop/src/lib/core/client.test.ts` on most full runs (seen: `held_output_past_the_cap_drops_that_slot_and_warns_once`, `output_after_a_detach_is_not_held`), always by timeout; the file alone passes 34/34. The tests wait on real timers and sockets, which a loaded machine slows past vitest's 5 s.

- [ ] Find which waits are real time and drive them with fake timers, or give the file its own timeout with the reason.

## #25 qursor-core tests fail on Linux

**State:** open · **Labels:** `bug`, `test` · **Opened:** 2026-12-04 · **From:** the remote-runtime evaluation (`docs/research/remote-runtime/15-poc-results.md`)

On Linux (x86_64, as root in a cloud sandbox, after `d178432` made the crate build there), `cargo test -p qursor-core --release` runs 708 tests: 699 pass, 9 fail. The path had never run on Linux (#7, #20).

- [x] `services::terminal::tests::spawn_runs_and_streams_output`: `/bin/sh -c 'echo HELLO_PTY'` exits and the stream is empty. Deterministic. The 50 MB `baseline_throughput` passes, so a short-lived child's output is lost, not every output. Also failing: `write_input_reaches_child_process`, `a_child_runs_with_the_login_shell_path`, `the_ambient_profile_leaves_the_config_variable_unset`, `kill_all_drops_every_terminal`.
  Fixed: on Unix the waiter now waits (up to 500 ms) for the reader to drain the last bytes before it reports the exit. `kill_all_drops_every_terminal` was a stale test: it spawned the same session three times, and a live session's second spawn returns the first terminal.
- [x] SSH tests against a real sshd: `ssh::sftp::tests::list_write_and_conflicts_against_a_real_sshd`, `terminal::tests::an_agent_reads_and_edits_files_on_the_terminals_server`, `terminal::tests::a_persistent_tab_survives_its_channel_and_keeps_agent_markers`. Not the sandbox: `RemoteFiles` used the calling thread's Tokio runtime, which an MCP tool thread need not have; it now uses the SSH pool's runtime. The persistent-tab test called `ssh::pty::bridge` outside a runtime, which the server never does; the test now enters one.
- [x] `files::tests::write_file_reports_an_unwritable_directory`: likely because the run was as root, which can write anywhere. Confirmed: it passes as a normal user. No code change; run the suite as a normal user.

---

## #26 A flooding PTY grows the core's memory without limit; `slow_client_closed_over_8mib` fails on slow CPUs

**State:** open · **Labels:** `bug`, `test` · **Opened:** 2026-12-06 · **From:** phase 2, remote runtime (ADR-0131)

`core_ws::slow_client_closed_over_8mib` fails every run on the cloud container used for phase 2, and on d178432 too, so it predates that work. An independent diagnosis found:

- The 8 MiB rule in `server/client.rs` works. The bytes never reach it fast enough: every PTY byte goes through the vt100 parser (`screen.feed`) before `emit_data`, and on `yes` output (`y\n`, a scrolled row per line) a debug build parses about 0.41 MB/s (release about 3.1 MB/s). The test needs about 0.6 MB/s to fill 8 MiB in its 15 s.
- The reader thread appends to an unbounded `Vec` while the parser lags (`services/terminal.rs`, the reader/flusher pair). The test process grew about 8 MB/s. Even release vt100 is slower than `yes`, so any flooding program grows the core's memory and its output lag without limit, whatever the clients do. This goes against §4 of the local-core spec (a slow consumer is bounded).

Tried: 512-character lines in the test, as the Windows branch does. It passed 3 of 8 runs, so it is not a fix and was not committed.

- [ ] Decide a cap or a drop policy for the reader's backlog (a design decision; an ADR if it drops output).
- [ ] Then make the test deterministic on a slow CPU, or build vt100 with `opt-level = 3` in the dev profile (changes every dev build).

## #27 Killing a herdr terminal leaves its foreground job running

**State:** closed (2026-12-06, f9392c2 and the next commit) · **Labels:** `bug` · **Opened:** 2026-12-06 · **From:** phase 2 QA, remote runtime (ADR-0131)

Found in real-window QA of F51 core tabs on the simulated server. A core tab running `sleep 8888` was closed while connected: its shell (`/bin/bash`) ended, but `sleep 8888` was left running, reparented to PID 1, in its own process group. The same happened with a kill run later from a pending kill (ADR-0133's companion fix in F51). `terminal.kill` on the herdr backend (`services/herdr.rs`, `Killer::kill`) asks herdr to kill the terminal, and that ends the shell only. A closed tab running `npm run dev` would leave the server process running.

- [x] Check what herdr's `terminal.kill` signals: HUP, TERM, KILL to the shell's process group and the foreground one, but it stops as soon as the shell exits. A job that ignores HUP (here inherited from `nohup`) survives.
- [x] The core ends what is left of the shell's session (session id = the shell's pid, read with `terminal.get` at kill time): TERM and CONT, then KILL after 500 ms. Linux only, where herdr serves.
- [x] A test in `tests/herdr_integration.rs`: a job with HUP ignored is gone after the kill.
- [ ] Follow-up: the native backend (portable-pty) sends HUP to the shell and then KILLs the shell only, so it has the same hole for a job that ignores HUP. The same sweep would close it.
