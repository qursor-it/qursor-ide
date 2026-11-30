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

**State:** open · **Labels:** `test` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

`apps/desktop/src-tauri/tests/core_link.rs` (~line 256, `shutdown_during_a_start`): the test shuts down 50 ms after starting `link()` and expects `link()` to fail. On a runner where qursor-core starts in under 50 ms, `link()` returns `Ok` before the shutdown and the test fails even though the fix (stopped flag under the link lock, `core_link.rs` ~574) is correct.

Make it deterministic: e.g. hold the start at a known point (a hook or a slow fake binary) instead of sleeping.

---

## #4 Re-link callback reads focus through the main thread and can stall a quit

**State:** closed (6b2b22f, 2026-11-30) · **Labels:** `bug` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

`apps/desktop/src-tauri/src/lib.rs` setup: the `keep_linked` callback calls `window.is_focused()` on every re-link, which waits for the main thread. If a re-link lands while the quit guard holds the main thread in `block_on` (up to 1 s), the callback waits for it; with a single runtime worker (1-CPU machine) this could stall the quit.

Fix: keep focus in a flag updated by `WindowEvent::Focused` and read the flag in the callback.

---

## #5 Renderer: tell a lost core connection from a refusal; gate footer shells on adoption

**State:** open · **Labels:** `bug` · **Opened:** 2026-11-30 · **From:** plan 1, local core (ADR-0127)

Two related renderer gaps left by plan 1:

- `apps/desktop/src/routes/__root.tsx` (~109): `liveAdopted` resolves even when the boot `terminal.list` fails. A retry is not safe today because `apps/desktop/src/lib/core/client.ts` rejects both "connection lost" (`lost()`) and "refused" (`fail()`) with `kind: 'Process'`, so a retry could loop forever on a permanent refusal.
- Footer-shell spawns are not gated on `liveAdopted`.

- [ ] Give the client distinct error kinds for lost vs. refused.
- [ ] Retry the boot list on "lost" only; gate footer-shell spawns on adoption.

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
- [ ] A real install and upgrade: NSIS hook that stops a running `qursor-core.exe`, `core_shutdown` before the updater restart.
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

**State:** open · **Labels:** `test` · **Opened:** 2026-11-30 · **From:** crash fixed in 26a5719

Two `tokio::time::timeout` calls were built as the argument of `block_on`, on threads with no runtime (`services/usage/poller.rs` `go_step`, the `CloseRequested` handler in `lib.rs`). Creating the timer there panics, and `panic = "abort"` turned it into an app crash ~60 s after launch (the poller's second tick, the first with the core ready) and on every window close. The full gate was green:

- `guarded()` in the poller catches the panic with `catch_unwind` in debug and test builds and only logs it, so a test would have passed anyway.
- No test drives `go_step` with a linked core, nor the close handler at all.

- [x] A test that runs `go_step` on a plain thread against a real core (like `tests/core_link.rs`) and fails on a panic instead of logging it.
- [ ] A test (or the smoke harness on Windows) that closes the window with a live core and checks the process exits cleanly.
- [x] Look for other `block_on(<future built outside>)` sites; consider a clippy lint or a grep in the gate. None found (2026-11-30); a grep guard is not added yet.
