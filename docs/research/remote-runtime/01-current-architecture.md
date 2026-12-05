> **Sintesi (it).** Mappa del runtime Qursor su `develop` @ `12a7afc`, letta dal codice.
> `qursor-core` (42,5k righe) possiede già ogni PTY, il pool SSH, il vault, le policy, le deleghe,
> i server MCP per sessione e il protocollo WebSocket verso l'app. Mancano per un server: avvio senza
> app (oggi esce con codice 4, verificato), vita indipendente su Linux/macOS (`--parent-pid`), PTY che
> sopravvivono al riavvio del core (approccio C rimandato, #23), kill del gruppo su Unix (#12), scheduler
> delle routine nel core, e circa 85 comandi Tauri su 124 che leggono il disco locale.
> Verifica aggiunta durante lo spike: a `12a7afc` il core **non compilava su Linux** (`dunce` dichiarata
> solo per Windows, usata in `server_files.rs:283`); corretto in `d178432`.
> Il resto del documento è il rapporto di analisi originale, in inglese.

# 01 — Qursor IDE runtime architecture (develop @ 12a7afc) vs a herdr-core-like daemon

Scope: read-only map of `.` at HEAD `12a7afc` (= `origin/develop`, "docs: handoff for phase 2"). Clone is **shallow** (`git rev-parse --is-shallow-repository` = true, develop has 50 commits visible), so commit counts between branches are meaningless; branch comparison below uses content diffs.

Legend for state: **IMPL** = code exists and is wired; **DOC** = documented/decided, not coded; **PLAN** = issue/handoff only. "Core" = `crates/qursor-core`; "App" = `apps/desktop/src-tauri`; "Renderer" = `apps/desktop/src`.

---

## 0. One-paragraph picture

Phase 1 (ADR-0127/0128/0130, plans 1–3) moved **every PTY** (agent, footer shell, SSH), the SSH pool/SFTP/tunnels, the vault, agent policy, the per-session MCP tool servers, the IDE bridge, delegations, attention decisions and suspend into `qursor-core`, a Tauri-free lib + bin. The app spawns it as a detached sidecar, hands the renderer `{url, secret, hostId}` via `core_endpoint`, and the renderer talks to it directly over a loopback WebSocket (JSON control + binary terminal frames, vt100 snapshot on reattach). **Everything else** — SQLite migrations, transcript indexer/FTS, file/git/gh/sops commands, Project Intelligence, usage poller, routine *scheduler*, OS notifications, updater — stays in the Tauri app and reads the local disk directly (≈85 of 124 Tauri commands). The core outlives the app **only on Windows**; on macOS/Linux it dies with the app (`--parent-pid` + 10 s grace) and POSIX kill is root-only (issue #12 open). PTYs always die with the core (no terminal worker; "approach C" deferred). That last gap is exactly what a herdr-core-like daemon provides.

---

## 1. Sizes (wc -l, includes in-file `#[cfg(test)]` modules)

| Area | LOC |
|---|---|
| `crates/qursor-core/src` (all .rs + 29 .sql migrations not counted) | **42,483** (+1,129 in `crates/qursor-core/tests`) |
| `apps/desktop/src-tauri/src` | **26,063** |
| Renderer `apps/desktop/src` (.ts/.tsx, non-test) | **55,232** (+12,894 test) |
| `packages/types/src` | 2,316 |
| Renderer core client `src/lib/core/{client,frames,mock}.ts` | 513 + 53 + 158 |
| `components/terminal/Terminal.tsx` | 1,592 |

`services/terminal.rs` alone is 6,572 lines (tests start at :3578, so ~3.6k production).

Per-component core LOC (files grouped): PTY/terminal stack 9,886 (`terminal.rs`, `terminal/agent_use.rs`, `screen.rs`, `term_capture.rs`, `osc_title.rs`, `child_env.rs`, `shell_path.rs`); server+protocol+bin 2,744; SSH (`ssh/*`, `servers.rs`, `server_files.rs`) 3,782; vault 498; policy 382; agent MCP tools (`agent_tools/*`, `canvas_tools.rs`, `mcp_wire.rs`) 4,083; IDE bridge 2,397; agents+agent_cli+profiles 3,536; routines 1,844; suspend 348; usage (core) 2,053; db+models 2,645; git 2,645; files 1,773; jsonl 823; attention 432; tray 256.
App: `core_link.rs` 1,020; indexer+watcher+search 1,890; intelligence 6,661; usage (app) 1,799; gh 3,926; git_* 1,271; taskbar widget 3,306; `lib.rs` 702.

---

## 2. Component map

Columns: files/symbols · responsibility · LOC · state · OS dep · Tauri dep · lives in · extractability · herdr-core replace? · regression risk.

### 2.1 PTY management
- **Files:** `crates/qursor-core/src/services/terminal.rs` (`TerminalManager`, `TerminalHandle`, `spawn` :2098, `spawn_shell` :2115, `openpty` via `portable_pty::native_pty_system` :2590, flusher `FLUSH_WINDOW` 16 ms :3111 / `BACKGROUND_FLUSH_WINDOW` 100 ms :3129 / `FLUSH_BYTES` 32 KiB :3114), `services/screen.rs` (vt100, `SCROLLBACK=5_000` :13, `SNAPSHOT_MAX=4 MiB` :18), `osc_title.rs`, `term_capture.rs`.
- **Responsibility:** one reader thread per PTY → coalescer → `EventSink::emit(TerminalData)` → per-client binary frames; status from OSC title (ADR-0015); screen model for snapshot and for agent `terminal_read`.
- **LOC:** ~9.9k incl. tests. **State:** IMPL. **OS:** ConPTY + Job Objects on Windows (`terminal.rs:38-40, 538-610`), Unix PTY; `portable-pty 0.8`. **Tauri:** none (EventSink). **Lives in:** core.
- **Extractability:** already extracted. **herdr-core:** yes — this is herdr-core's core competence (PTY ownership + attach/detach + survive restarts). Qursor-specific add-ons that must survive a swap: OSC-title status parsing, `UiState` visible/background flush windows, vt100 screen for ADR-0109 agent use, title/hook-driven session adoption. **Risk: HIGH** — P1 rule "no pooled xterm destroyed/recreated" (specs/10-performance.md P1), echo/throughput budgets (P9: echo p95 ≤ baseline+1 ms), snapshot exactness under the screen lock (ADR-0130).

### 2.2 Process spawning
- **Files:** `terminal.rs` `spawn_inner`/`PtyRequest`; `services/child_env.rs` (env scrubbing: AppImage vars, `CLAUDE_CODE_CHILD_SESSION`, specs/03 §TerminalManager), `services/shell_path.rs` (login-shell PATH, `warm()`), `services/agent_cli.rs` (three-tier binary discovery), `services/wsl.rs` (ADR-0044). Other spawn sites: core `ssh/mod.rs`, `usage/statusline.rs`, `sops.rs`; app `intelligence/provider.rs` (analysis `claude -p`, kills with `kill(-pid)`), `usage/codex_app_server.rs`, `gh/run.rs`, `git_cli.rs`, `reveal.rs`, `core_link.rs`.
- **State:** IMPL. **OS:** heavy (PATH/PATHEXT, WSL, AppImage, Windows quoting). **Tauri:** none in core. **Lives in:** core for PTY children; app for non-PTY helper processes.
- **herdr-core:** partially — herdr can own the spawn, but argv/env construction (profiles → `CLAUDE_CONFIG_DIR`/`CODEX_HOME`/`XDG_DATA_HOME`, `--session-id`/`--resume`, `--mcp-config`, `--settings` with hooks) is Qursor domain logic and must be passed into herdr as a fully-formed command+env. **Risk: HIGH** (env bugs historically broke transcripts — specs/03 :958).

### 2.3 Supervision, kill-on-quit, process groups (#12)
- **Files:** `terminal.rs` `TerminalHandle::kill_process_tree` :784-799, `kill` :2965, `kill_all` :3062-3087 (delegates first, 500 ms grace), `impl Drop for TerminalManager` :3089; Windows `WinProcessJob` (`JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, `TerminateJobObject` :610), `kill_process_tree(pid)` taskkill fallback :661.
- **Unix:** only `self.killer.lock().kill()` (:798) on the root → grandchildren (MCP servers, tool shells) can survive. **Issue #12 OPEN** (issues.md:184): "Kill the process group (killpg SIGTERM then SIGKILL)". Blocks suspend on Unix (ADR-0128 Windows-only) and survival on Unix (#16).
- **Core lifetime:** `server/mod.rs` `KEEP_ALIVE = cfg!(windows)` :51, `lifecycle_on_idle` :86, `GRACE` 10 s :44, `IDLE_EXIT` 30 s :47, `watch_parent` polls `--parent-pid` every 500 ms :252.
- **State:** Windows IMPL; Unix partial (root kill only). **herdr-core:** yes, and it would *fix* #12 if herdr already kills process groups — verify. **Risk: HIGH** (AGENTS.md "Kill-on-quit is non-optional"; ADR-0005 narrowed by ADR-0130 — the "forgotten agents" anti-goal requires a visible indicator whenever sessions outlive the app).

### 2.4 Agent lifecycle (adoption, status, hooks)
- **Files:** `agents/{mod,claude,codex,opencode}.rs`, `terminal.rs` (`adopt_session`, `SessionAdoptedEvent`), `services/suspend.rs` (`parse_hook`, `HookState`, `should_suspend` :98, `hooks_settings` :116), per-session tools server `/hooks` route (`agent_tools/server.rs:165`).
- Claude: id minted by Qursor (`IdSource::Ours`, `--session-id`); Codex: adopt from title (`IdSource::Agent`, ADR-0062); OpenCode: `LiveOnly` + plugin signal files in `<data_dir>/opencode` (ADR-0118/0124/0129). `/clear` re-adoption via `Stop`/`UserPromptSubmit` hooks (#14 closed); re-keying of session-keyed stores via `with_adopted_tap` (`server/wiring.rs:87`, #22).
- **State:** IMPL. **Tauri:** none. **Lives in:** core. **herdr-core:** no — this is agent-semantic logic on top of the PTY; keep in Qursor, feed it from herdr's byte stream/events. **Risk: MED-HIGH** (subtle races documented in #22 open sub-items).

### 2.5 Session lifecycle and suspend (ADR-0128)
- **Files:** `terminal.rs` `suspend_idle` :1412, `suspend_all` :1449, `suspended` :1493, `SUSPENDED_FILE="suspended.json"` :383; `server/mod.rs` `suspend_idle` tick 30 s :344 — **`#[cfg(windows)]`** (:229-230); wire `core.suspendAll` :949; renderer resume-on-focus in `Terminal.tsx` (`resumeSuspended`).
- Suspend = kill process tree + `TerminalExit{suspended:true}`; resume = renderer respawns with `--resume`. Claude only; Codex/OpenCode/shell/SSH never suspended.
- **State:** IMPL Windows; DOC/blocked on Unix (#12). Updates suspend Claude sessions on all OSes (plan 3). **herdr-core:** partial — if herdr keeps PTYs alive across daemon restarts, `suspendAll`-for-update becomes unnecessary (#23); idle-suspend (RAM reclaim) remains Qursor policy. **Risk: MED.**

### 2.6 Session persistence
- `core/suspended.json` (core, atomic via `fs_atomic.rs`); `core/core.json`, `core.lock`, `host-id`, `core.log` (`server/record.rs`); renderer tabs persisted in zustand `persist` stores (`store/terminalStore.ts`, `shellStore.ts`, `serverStore.ts` …, localStorage) — "Restore open tabs" (F16); `terminal.retainSuspended` prunes the core set at boot/tab close.
- DB tables touched by the core: `session_worktrees`, `session_routines`, `delegate_sessions` (mig 9008), `agent_audit` (9005), `routines`, canvases, `settings`.
- **State:** IMPL. **herdr-core:** no direct equivalent needed for these Qursor stores; herdr's own session registry would replace `terminal.list`/`suspended.json` semantics only if it persists PTY metadata. **Risk: MED** (two sources of truth: renderer localStorage tabs vs core).

### 2.7 Transcript indexing
- **Files:** app `services/indexer.rs` (1,311), `watcher.rs` (notify, per-profile roots), `search.rs`; core `services/jsonl.rs` (parser, shared), migrations `0002_fts`, `0020_messages_table`, `0021_incremental_index` (ADR-0003, ADR-0053 external-content FTS5).
- Reads `~/.claude/projects/**.jsonl`, Codex/OpenCode stores (read-only, ADR-0004). `with_live_ids` asks the core which sessions are live (`lib.rs:179-197`).
- **State:** IMPL. **OS:** fs watching (notify). **Tauri:** yes (`Indexer::for_app(db, AppHandle)`, emits `indexer:progress`, `sessions:changed`). **Lives in:** app. **Extractability:** medium — logic is plain Rust, coupling is AppHandle emit. **herdr-core:** no (out of scope for a PTY daemon); for a remote host it must move into the host-side core (handoff step 6). **Risk: MED** (FTS parity).

### 2.8 SQLite
- **DB:** single `<app_data_dir>/factorai.db`, WAL. Migrations (29, `0001`…`9008`) live in **core** (`crates/qursor-core/src/db/mod.rs:11-114`, SQL in `db/migrations/`), but **only the app runs them**: app `Db::open` (`db/mod.rs:230`, called `lib.rs:71`); core `Db::open_existing` (`:185`) requires the `_meta migration:*` ledger to match exactly, else `NotReady` → exit 4; `busy_timeout` 5 s (:196).
- Writers: app (everything), core (adoption, worktrees, routines via agent tools, canvas links, delegations, audit). Two processes writing one WAL DB.
- **State:** IMPL. Additive-only migration rule: DOC/PLAN (#23; past 0004/0007/0011/0012/0018/0020 were destructive). Core self-migration for a server: PLAN (handoff step 4). **herdr-core:** no; herdr would not touch this DB. **Risk: MED** (core refuses to start on ledger mismatch — any herdr-side process must not depend on it).

### 2.9 Agent registry / provider adapters
- `agents/mod.rs` `REGISTRY: [AgentDescriptor; 3]` :214 — Claude (`CLAUDE_CONFIG_DIR`, `IdSource::Ours`), Codex (`CODEX_HOME`, `Agent`), OpenCode (`XDG_DATA_HOME`, `LiveOnly`). Capability model ADR-0060 (spawn required; discovery/transcripts/status optional). Profiles = config-dir per spawn (ADR-0036/0061) in `services/profiles.rs` (1,051).
- **Gemini: NOT implemented** — `descriptor("gemini") == None` asserted (`agents/mod.rs:327`); roadmap #31 / hai-runtime vision only (PLAN).
- **State:** IMPL (3 agents). **Tauri:** none. **Lives in:** core. **herdr-core:** no (agent semantics); but if herdr has its own agent adapters there is overlap/conflict to resolve. **Risk: MED.**

### 2.10 Delegation (ADR-0119/0121/0125/0126)
- `agent_tools/delegations.rs` (625): `Delegations`, `MAX_PER_PARENT=8` :24, `begin` :195, `pending_launches` :361 (re-announce on renderer join); MCP tools `startSession`, `getDelegation`, `completeDelegation`; wire `delegations.list/resolve`, event `delegationsChanged`, `agentSessionStart`. Kill ordering children-first (`terminal.rs:2965-2995`, `kill_all` partitions delegates :3075).
- **Orchestration of the actual start stays in the renderer** (profile/worktree choice), which then calls `terminal.spawn`; with no renderer, starts queue in the core (ADR-0130; at-most-once accepted, #19).
- **State:** IMPL. **herdr-core:** herdr's "agent delegation" overlaps conceptually but Qursor's version is human-confirmed (ADR-0119) and bound to MCP tool servers per session; replacing it means re-implementing confirmation + result-once semantics on herdr. Prefer keeping Qursor's. **Risk: HIGH** (ADR-0126 invariants: delegates never outlive parent).

### 2.11 Routines and scheduling (ADR-0026/0028/0030)
- `crates/qursor-core/src/services/routines.rs` (1,844) holds `Runner` + store. **The scheduler ticks in the app**: `services::routines::Runner::new(...)` `lib.rs:202` and `routines.start()` `lib.rs:295` ("Ticking starts with the window"). The **core** builds a second `Runner` (`server/mod.rs:197-198`) used only for `mark_started` on `terminal.spawn` (:619) and the agent tools `createRoutine/updateRoutine/listRoutines/setRoutineEnabled`. Fire → Tauri event `routine:fire` → renderer spawns via core. Cron via `croner`.
- **State:** IMPL in app; moving scheduler into core = PLAN (handoff step 7). **Tauri:** app side uses `TauriSink`. **herdr-core:** no (unless herdr has a scheduler; still policy is Qursor's). **Risk: MED** (claim-before-record ADR-0030; duplicate fires if two runners tick).

### 2.12 SSH via russh (ADR-0105)
- `services/ssh/{mod,pool,pty,tunnel,sftp}.rs` (`Pool`, one connection per server, channels as `portable_pty` master/child in `ssh/pty.rs`), `servers.rs` (1,412; `.server` files per ADR-0116), `server_files.rs` (agent file tools over SFTP), `KnownHosts`. Wire: `server.*`, `tunnel.*`, `sftp.*` in `server/remote.rs:34-250`, `server.openShell/endTab` in `server/mod.rs:787-815`. Idle reaper `SSH_REAP` 20 s.
- **State:** IMPL. **OS:** `russh` with `ring`. **Tauri:** none. **Lives in:** core (app keeps folder CRUD + `ssh_config_hosts`). **herdr-core:** possibly for the PTY side if herdr can host non-local "PTYs"; russh pool/tunnels/SFTP/policy are Qursor-specific. **Risk: MED-HIGH.**

### 2.13 Servers management
- Folder/file CRUD in app `commands/servers.rs` → core `servers.rs` (`create_folder` writes dirs, `fix_file` rewrites `.server`); list/save/delete over the wire. `server_agent_project` creates `<data_dir>/servers/<id>` project. Audit `agent_audit` table. **State:** IMPL. **herdr:** no. **Risk:** LOW-MED.

### 2.14 Persistent terminals (ADR-0111)
- Remote **tmux** only: `ssh/mod.rs:321-334` (`tmux new-session -A -s qursor-<tab>`), passthrough for agent markers, rest-state asked over exec channel. Survives app *and* core (lives on the remote). **Local persistent shells: none** — local PTYs die with the core.
- **State:** IMPL (SSH). **herdr-core:** this is the local analogue herdr gives for free (local PTYs surviving daemon restart). **Risk:** LOW to keep as is.

### 2.15 Credential vault (ADR-0106, amended by ADR-0130/0120)
- `services/vault.rs` (498): AES-256-GCM entries in `<data_dir>/secrets.vault`, key in OS keychain (`keyring 4`) or Argon2id master password; `open`, `unlock` :157, `lock` :175, `set_master_password` :238. Relocks when last app disconnects. OpenCode Go key stored here (ADR-0120, `usage/mcp.rs` `GoUsage`). Wire `vault.*`.
- **State:** IMPL. **OS:** keychain (Credential Manager/Keychain/Secret Service). **Server mode:** no keychain → DOC/PLAN (handoff "Vault sul server"). **herdr:** no. **Risk:** MED (no secret may reach renderer/log — ADR-0106 §4).

### 2.16 Policy enforcement (ADR-0110/0109/0112)
- `services/agent_policy.rs` (382): free/confirm/readonly, `Confirmations`, `Answer`, audit rows; `terminal/agent_use.rs` (619) markers OSC 633, clean-prompt checks, human-keeps-turn; `agent_tools/terminals.rs` MCP tools `terminals_list/run/read/send_keys`. Wire `agentTerminal.link/links/unlink/answer`, event `agentTerminalConfirm/Run`.
- **State:** IMPL. **Depends on** reading the PTY byte stream + vt100 screen *inside the same process* as the PTY (`term_capture.rs`). **herdr-core:** if herdr owns the PTY, Qursor needs a tap on output + a typed-input path with "human is typing" timing; non-trivial. **Risk: HIGH.**

### 2.17 Git worktrees
- Reads: core `services/git.rs` (git2, `worktrees` :1090, `worktree_paths` :1263) used by app commands. Creation: by the agents themselves (reported via IDE bridge → `session:worktree`/`sessionWorktree` event, stored `session_worktrees`), and by app `gh/checkout.rs` (`git worktree add`, ADR-0079). Writes via git CLI (ADR-0089) in app `git_ops.rs`/`git_cli.rs`.
- **State:** IMPL. **Tauri:** app commands. **herdr:** no. **Remote:** must move to host core (step 6). **Risk:** MED.

### 2.18 MCP servers (ADR-0029, ADR-0017)
- **Two** per session, both in core: (a) **agent tools** streamable-HTTP MCP, hand-rolled, loopback random port + bearer token (`agent_tools/server.rs:60-62`, routes `/mcp` and `/hooks`); tools: routines, canvas (`canvasRead/Patch/Outline/FreeSpot`), `startSession`, delegations, `getUsageLimits`, terminals. (b) **IDE bridge** WebSocket `ws-ide` + lockfile `~/.claude/ide/<port>.lock` (`services/ide/server.rs:112`, `lockfile.rs`), `openFile`/`getOpenEditors` fail with no client.
- **State:** IMPL. **Coupling:** both are started at PTY spawn and their port/token is baked into the CLI argv/settings. **herdr-core:** no; but if herdr spawns the process, Qursor must still start these servers before spawn and pass the config — and they must live as long as the PTY (today: same process). If herdr survives a Qursor-core restart and Qursor-core does not, the MCP endpoints die under a live agent. **Risk: HIGH** (this is the main architectural mismatch).

### 2.19 Usage monitoring (ADR-0086)
- App: `services/usage/{poller,claude_api,codex_app_server,codex_log,session_cost,prices}.rs` (1,799) writes `usage.json`, emits `usage:changed`, feeds Windows taskbar widget (`platform/taskbar_widget`, 3,306). Core: `usage/store.rs` read-only, `usage/mcp.rs` (Go key + `getUsageLimits` tool), `usage/statusline.rs` (statusline command injected into Claude `--settings`), `usage/child_guard.rs`.
- **State:** IMPL. **Tauri:** app side yes. **herdr:** no. **Risk:** LOW.

### 2.20 Tauri IPC
- 124 commands in `generate_handler!` (`lib.rs` ~:360-496): canvas 9, core 5, files 10, gh 9, git 14, intelligence 15, profiles 8, projects 5, routines 7, servers 7, sessions 9, settings 6, sidebar 5, sops 3, terminal 3, updates 1, usage 7, webview 1. Tauri events still in use (renderer `lib/tauri.ts`): `app:quit-requested`, `canvas:changed`, `file:changed`, `indexer:progress`, `intelligence:*` (3), `profiles:changed`, `routine:fire`, `routines:changed`, `sessions:changed`, `usage:changed`, `usage:open-details`. Terminal commands/events (`terminal:*`) are **gone** — replaced by the WS protocol (specs/03 :74-76).
- **herdr:** n/a. **Risk:** n/a.

### 2.21 Event streaming / app↔core WebSocket — see §5 for the exact protocol.
- Core side `server/mod.rs` (1,185), `server/client.rs` (304), `protocol/{messages,frame}.rs`; app side `core_link.rs` (`CoreLink`, `CoreCell::keep_linked` relink 100 ms→2 s); renderer `lib/core/client.ts` (`connectCore`, `coreClient(hostId='local')` :496).
- **State:** IMPL (v1). **herdr-core:** herdr has its own protocol; adopting it means either (a) Qursor-core becomes a herdr client and keeps serving the renderer (two hops, loses the "shortest data path" goal of design §4), or (b) the renderer speaks herdr's protocol for bytes and Qursor-core's for control (two sockets, two auth secrets). **Risk: HIGH.**

---

## 3. Dependency graph

```mermaid
graph TD
  subgraph Renderer["apps/desktop/src (React, 55k)"]
    R_client["lib/core/client.ts<br/>coreClient(hostId='local')"]
    R_tauri["lib/tauri.ts (invoke/listen)"]
    R_term["components/terminal/Terminal.tsx<br/>xterm pool"]
    R_stores["zustand persist stores<br/>(open tabs)"]
  end
  subgraph App["apps/desktop/src-tauri (26k)"]
    A_lib["lib.rs setup / quit guard"]
    A_link["core_link.rs CoreCell/CoreLink"]
    A_cmds["commands/* (124)"]
    A_idx["indexer + watcher + search"]
    A_intel["intelligence/*"]
    A_usage["usage poller + taskbar widget"]
    A_gh["gh/* git_ops git_cli"]
    A_rout["routines Runner (ticks)"]
    A_sink["tauri_sink.rs"]
  end
  subgraph Core["crates/qursor-core (42k, no Tauri)"]
    C_bin["bin/qursor-core.rs"]
    C_srv["server/{mod,client,remote,wiring,record}"]
    C_proto["protocol/{messages,frame}"]
    C_term["services/terminal.rs + screen + agent_use"]
    C_agents["agents/{claude,codex,opencode}"]
    C_tools["agent_tools/* (MCP http) + delegations"]
    C_ide["ide/* (ws-ide bridge + lockfile)"]
    C_ssh["ssh/* pool pty tunnel sftp + servers"]
    C_vault["vault.rs"]
    C_pol["agent_policy.rs"]
    C_susp["suspend.rs"]
    C_rout["routines.rs (store + Runner)"]
    C_db["db/ (migrations SQL, Db)"]
    C_git["git.rs files.rs jsonl.rs sops.rs canvas.rs"]
    C_sink["event_sink (CoreEvent)"]
  end
  DB[("factorai.db WAL")]
  CL[("~/.claude, ~/.codex, opencode stores")]
  R_client -- "WS 127.0.0.1 JSON+binary" --> C_srv
  R_tauri -- "Tauri IPC" --> A_cmds
  R_tauri -- "core_endpoint" --> A_link
  R_term --> R_client
  A_link -- "WS client (clientType app)" --> C_srv
  A_link -- "spawn sidecar, read ready line" --> C_bin
  A_lib --> A_link & A_idx & A_intel & A_usage & A_rout
  A_cmds --> C_git & C_db & C_rout
  A_rout --> C_rout
  A_rout --> A_sink
  A_idx --> DB & CL
  A_intel --> DB & CL
  A_lib -- "Db::open (migrates)" --> C_db
  C_bin --> C_srv --> C_proto
  C_srv --> C_term & C_ssh & C_vault & C_tools & C_rout
  C_term --> C_agents & C_tools & C_ide & C_pol & C_susp & C_sink & C_ssh
  C_tools --> C_rout & C_git
  C_srv -- "Db::open_existing" --> C_db --> DB
  C_term --> CL
```

Cargo: workspace members `apps/desktop/src-tauri` (crate `qursor-ide`, lib `factorai_lib`) and `crates/qursor-core` (`Cargo.toml:2`). The app depends on the core lib and re-exports `agents, db, error, models` (`lib.rs:8`) and `services::{agent_cli, agent_policy, agent_tools, canvas, child_env, event_sink, files, git, hash, ide, jsonl, routines, servers, settings, shell_path, sops, terminal}` (`services/mod.rs` end). Core has no Tauri/GUI deps; optional `tray` feature (Windows: `tray-icon`, `png`).

---

## 4. Tauri commands that read/write the local disk directly (measures handoff step 6)

Classification by reading command bodies (`apps/desktop/src-tauri/src/commands/*.rs`); "disk" = local filesystem, git repo, agent transcript store, or local CLI probing a local path.

| Module | Total | Touch local disk | Which |
|---|---|---|---|
| files | 10 | 10 | list_dir, read_file, write_file, read_image, probe_media, read_pdf, path_kinds, reveal_in_file_manager (desktop-only), watch_file, unwatch_file |
| git | 14 | 14 | all (git2 reads, git CLI writes, git_ask_agent spawns an agent on the repo) |
| gh | 9 | 9 | gh CLI in the repo; gh_pr_checkout writes a worktree |
| intelligence | 15 | 15 | DB + transcripts + CLAUDE.md files; start_analysis spawns `claude -p` |
| canvas | 9 | 9 | 6 file ops + get/set_canvas_session, list_canvas_origins (resolve project root + scan) |
| sessions | 9 | 7 | list_sessions (canonicalize), get_session_tail, session_transcript_path, list_running_subagents, search_sessions (FTS index of local transcripts), delete_session (trash), set_session_worktree (git); DB-only: clear_session_worktree, set_session_pinned |
| sops | 3 | 3 | sops CLI on files |
| projects | 5 | 4 | add_project (is_dir + scan), remove_project (rescan), list_import_candidates (agent stores), resolve_project_path; list_projects DB-only |
| servers | 7 | 6 | create/rename/delete_server_folder (dirs in project), fix_server_file, ssh_config_hosts (~/.ssh/config), server_agent_project; agent_audit DB-only |
| usage | 7 | 2 | session_usage, session_plan (transcripts); others in-memory/DB/core |
| settings | 6 | 4 | check_claude_cli, check_agent_cli, validate_* (probe local binaries) |
| profiles | 8 | 2 | create_profile (triggers scan), suggest_profile_dir; rest DB |
| core, terminal, routines, sidebar, updates, webview | 22 | 0 | — |
| **Total** | **124** | **≈85** | (≈69% of the command surface; ≈60 if you count only file/git/gh/intelligence/canvas/sops/sessions) |

Plus non-command disk readers that must also move for a remote host: indexer/watcher (`indexer:progress`, `sessions:changed`), media loopback HTTP server (`services/media_server.rs`, ADR-0057), file watch (`file:changed`), usage poller (statusline files, Codex logs), and renderer `convertFileSrc` use in `Terminal.tsx`/`lib/tauri.ts`.

---

## 5. App ↔ core WebSocket protocol (exact)

Transport: `ws://127.0.0.1:<random>` (`server/mod.rs:199`); one TCP+WS per client; `PROTOCOL_VERSION = 1` (`protocol/mod.rs`). TS mirror `packages/types/src/core.ts`.

**Handshake** (`server/client.rs`):
- Origin header must be absent or one of `tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`, `http://localhost:1420` (`ORIGINS` :42, `check_origin` :136) else 403.
- First frame (within `SILENCE`=20 s) must be text `{"type":"hello","secret","clientId","clientType":"app|renderer|cli","protocolVersion","appVersion","capabilities":[]}` (`messages.rs` `ClientMsg::Hello`). Secret = 32-byte hex, compared constant-time (`tokens_match`, :166); `Debug` redacts it.
- **Only `secret` and `client_type` are read** (:162); `protocolVersion`, `appVersion`, `capabilities` are ignored by the core. Reply `{"type":"server_info","hostId","version","protocolVersion":1,"features":[]}` — `features` is always empty (:173). So capability negotiation is **DOC only**; the renderer checks `protocolVersion` on `server_info` (`client.ts:282`).
- Joined before `server_info`; a stopping core answers nothing.

**Control (JSON text frames):**
- Client→core: `{"type":"ping"}`, `{"type":"request","requestId":u64,"method":string,"params":any}`.
- Core→client: `{"type":"pong"}`, `{"type":"response","requestId","result"}`, `{"type":"rpc_error","requestId","error":{"kind","message"}}`, `{"type":"event","event":<name>,"payload":{...}}`.
- Liveness: client pings every 10 s; core drops a client silent for 20 s. Backpressure: per-client unbounded mpsc with byte counter; > `MAX_QUEUED` 8 MiB → connection closed (`client.rs:31`); no 4 MiB resync (design choice 3).
- **48 RPC methods** (`server/mod.rs:606-958` = 33, `server/remote.rs:34-250` = 15):
  - terminal: `terminal.spawn` (returns `{id, agent, slot}`), `shell.spawn` (`{id, slot}`), `terminal.attach {terminalId, snapshot}` (`{slot}`), `terminal.detach {slot}`, `terminal.kill {id}`, `terminal.list`, `terminal.suspended`, `terminal.retainSuspended {sessionIds}`, `terminal.visibility {terminalId, visible}`, `shell.killForProject`, `shell.reapMissingCwd`
  - sessions/delegation: `session.start {projectId, agent?, fresh?}` (returns a new session id), `delegations.list`, `delegations.resolve {id, approve}`
  - IDE bridge: `ide.reportUi`, `ide.resync`, `ide.mention`
  - SSH: `server.openShell`, `server.endTab`, `server.list/save/delete/disconnect`, `tunnel.list/save/delete/start/stop`, `sftp.list/download/upload/mkdir/rename/remove`
  - agent terminal policy: `agentTerminal.link/links/unlink/answer`
  - vault: `vault.status/unlock/lock/setMasterPassword`
  - usage: `usage.go`, `usage.setGoKey`
  - core: `attention.focus`, `core.counts` (`{live, working, agents}`), `core.shutdown {keepTerminals:false}` (`true` → InvalidInput "not supported yet", :942-946), `core.suspendAll` (`{suspended, notSuspended}`, then exit)
- **Events** (`services/event_sink.rs:35-60`, `CoreEvent`, camelCase): `terminalStatus`, `terminalExit` (has `suspended`), `sessionAdopted`, `sessionWorktree`, `agentSessionStart`, `delegationsChanged`, `ideOpenFile`, `ideStatus`, `agentTerminalRun`, `agentTerminalConfirm`, `routinesChanged`, `routineFire`, `attention`. `TerminalData` is never JSON. `emit_to_renderer` + `or_else` queues renderer-only events when no renderer is connected.

**Binary frames** (`protocol/frame.rs`): `op u8 | slot u16 BE | payload`. `1 Output` (core→client), `2 Input` (client→core), `3 Resize` (payload `cols u16 BE, rows u16 BE`), `4 SnapshotBegin`, `5 SnapshotData` (≤ `SNAPSHOT_CHUNK` 64 KiB), `6 SnapshotEnd`. Slots are per-connection, never reused (`client.rs` `Slots.last`). Snapshot = `vt100` `contents_formatted` of 5,000-row screen capped at 4 MiB, built under the terminal's screen lock (lock order screen → clients → slots), sent before the attach response; no revision numbers (ADR-0130). Measured reattach ~1 ms typical, 97 ms median for a 4 MiB coloured snapshot (specs/10 P9).

**Who uses what:** renderer uses ~41 methods (counted string literals; terminal/shell/server/tunnel/sftp/vault/ide/delegations/agentTerminal/core.counts). App `CoreLink` (clientType `app`) uses `attention.focus`, `core.counts`, `core.shutdown`, `core.suspendAll`, `shell.reapMissingCwd`, `usage.go`, `usage.setGoKey`.

**Other loopback servers in the core** (not this protocol): per-session agent-tools HTTP MCP (`/mcp`, `/hooks`, bearer token) and per-session IDE bridge WS (`ws-ide`, lockfile auth). The app also runs a loopback media HTTP server (ADR-0057).

---

## 6. How the core is launched and bound to the app

- **Binary:** `qursor-core --data-dir <path> [--parent-pid <pid>]` (`bin/qursor-core.rs:1-133`). Takes `core.lock` (exit 3 if held), opens DB (`open_existing`, exit 4 if not migrated), binds, writes `core/core.json` (pid, protocolVersion, appVersion, port, secret; 0600, atomic), prints one line `{"ready":true,"port":N}`, redirects stdout to null, logs to `core/core.log`. Exit 2 bad args, 1 other.
- **Bundling:** Tauri `bundle.externalBin: ["binaries/qursor-core"]` (`tauri.bundle.conf.json:7`), built by `scripts/build-core.mjs` (`--bundle` = release + `--features tray` on Windows). Found at runtime beside the app exe (`core_link::sidecar` :590). Windows NSIS hook stops a running `qursor-core.exe` from the same install path before overwrite (`windows/hooks.nsh:37-43`). No per-version copy yet (#23).
- **Discovery/attach:** app setup (after `Db::open` migrates, `lib.rs:71`) creates `CoreCell` (`lib.rs:144-150`) and `keep_linked` off-thread (:160): read `core.json` → connect+hello; on failure spawn; if exit 3 retry every 250 ms up to 10 s (`HOLDER`, `core_link.rs:46-48`). Renderer gets endpoint via `core_endpoint` (`commands/core.rs:15`).
- **Linux/macOS:** `detached_spawn` = `cmd.process_group(0)` (`core_link.rs:540-543`; note: new process group, not `setsid` as the design says). App passes `--parent-pid` (`spawn_args` :444-451). Core: `KEEP_ALIVE=false` → `watch_parent` every 500 ms → immediate shutdown when app is gone; last client gone → `GRACE` 10 s → `kill_all` + exit (`server/mod.rs:44-91, 252-258`). No tray, no suspend. Quit dialog has only "Stop all". So effectively still ADR-0005 kill-on-quit, but PTY kill is root-only (#12).
- **Windows:** flags `DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW | CREATE_BREAKAWAY_FROM_JOB`, falling back without breakaway on ERROR_ACCESS_DENIED (`core_link.rs:516-537`); no `--parent-pid`; app checks `IsProcessInJob` on each link (`:549-570`), and if in a job (or unknown) hides "Leave them running" (#17). Core exits `IDLE_EXIT` 30 s after no client and no live PTY; tray "N active · M suspended" (`tray.rs`); each PTY in its own kill-on-close Job Object, so a core death still kills its children.
- **Quit path:** `CloseRequested` → `close_requested` (`lib.rs:~540`) refreshes `core.counts` (1 s bound) → `QuitDecision::{Ask,Keep,Stop}`; Stop → `core.shutdown` synchronously; renderer buttons → `app_quit_confirmed` / `app_quit_keep` (`commands/terminal.rs:21-41`). Update → `core_suspend_all` (10 s) → `core.suspendAll`; failure → `core_resume_after_failed_update`.

---

## 7. herdr-core fit — summary judgement

| Concern | qursor-core today | herdr-core-like daemon | Verdict |
|---|---|---|---|
| PTY ownership, attach/detach, multi-client | IMPL (slots, vt100 snapshot, 8 MiB drop) | core feature | Replaceable; must keep P9 budgets and snapshot fidelity (vt100 limits #18/#21 — herdr may be better) |
| PTYs survive **daemon** restart/update | NO (approach C deferred; #23) | core feature | **Main gain** — removes `suspendAll`-for-update and most of #23 |
| PTYs survive **app** on macOS/Linux | NO (#16, needs #12 + tray) | daemon-native | Gain, but the "forgotten agents" indicator (tray/notice) is still Qursor's to provide |
| Unix process-group kill | NO (#12) | verify | Gain if herdr does killpg |
| Agent semantics (ids, adoption, hooks, suspend policy, OSC status) | IMPL in `terminal.rs` | absent/different | Keep in Qursor; needs an output tap + event stream from herdr |
| Per-session MCP tools + IDE bridge + `/hooks` | IMPL, same process as PTY | absent | **Mismatch**: their lifetime must equal the agent's; if herdr outlives qursor-core, these must either move into a herdr plugin or be restartable with stable port/token (argv baked at spawn) |
| Agent-terminal policy (ADR-0109/0110/0112) | IMPL, reads PTY+screen in-process | absent | Needs low-latency input/output hooks; HIGH risk |
| Delegation (ADR-0119/0125/0126) | IMPL, human-confirmed, children-first kill | has "agent delegation" | Semantic conflict; keep Qursor's, map onto herdr spawn/kill |
| SSH pool/SFTP/tunnels/vault | IMPL | likely absent | Keep in qursor-core |
| Disk-bound features (files/git/indexer/intelligence/usage) | in app, ~85 commands | absent | Unaffected; remote-host story still needs them in a host core (handoff step 6, biggest block) |
| Routines scheduler | app (ticks only with window open) | maybe | Independent; moving to a daemon is PLAN either way |

Recommended seam if adopting herdr: replace **only** the `portable_pty` open/read/write/resize/kill layer under `TerminalManager::attach` (the same seam `ssh/pty.rs` already uses to present an SSH channel as a `portable_pty` master/child, ADR-0105 §2) with a herdr-backed master/child, keep `screen.rs`, flusher, title/hook logic, MCP servers and the existing WS protocol in qursor-core. That keeps the renderer, packages/types and P1 untouched, at the cost of one extra local hop (budget: +1 ms echo p95).

---

## 8. Branches

- `origin/develop` = HEAD `12a7afc`, the most advanced line: phase 1 plans 1, 2, 3 done (local core, Windows survival, update-suspend), issues through #24.
- `origin/feat/qursor-core` (tip `a2c76e4`, 2026-11-26, "handoff for qursor-core plan 1 after Task 1"): an **early snapshot of plan 1** (Task 0–1: PTY baseline + EventSink). `git diff --stat origin/develop origin/feat/qursor-core`: 218 files, +3,932/−18,062 (i.e. develop has ~18k more lines). Files present only there: `docs/superpowers/plans/2026-11-26-local-core-1-HANDOFF.md` (status table of plan 1 Task 0–1), `apps/desktop/src-tauri/src/commands/ide.rs` (Tauri `ide_report_ui` etc., superseded by wire `ide.reportUi/resync/mention`), `src-tauri/src/agents/opencode-session.mjs` (moved to `crates/qursor-core/src/agents/`). **Nothing of value not in develop** except the historical handoff note.
- `origin/refactor/hai-runtime-extraction` (tip `e29cbed`, 2026-11-25, baseline develop@`b5cb196`): **documentation only**, no code extraction ("No code extraction, compilation, tests or provider validation performed", STATUS.md). Diff vs develop: 276 files, +4,286/−23,347 (older tree). Unique content: `specs/hai-runtime-extraction/` (README, 00–11, STATUS; ~150 lines) — a programme E0–E7 for a reusable `hai-core` + headless Linux runtime + future cloud (isx sandboxes, Gemini/Grok CLIs, subscription-only billing, host broker/trust domains, multi-client control leases). Also `apps/desktop/src/hooks/useAgentSessionStarts.ts` and `commands/ide.rs`, both superseded in develop (agentSessionStart now handled in `lib/tauri.ts` / core client). Its HAI-P03 ("execution owner controls lifecycle; disconnect ≠ stop; reboot recovery = metadata+resume, not resurrection") and HAI-P04 (transport-independent events, bounded replay) are still-useful requirements for a herdr decision; ADR-0127 effectively implemented E1/E3/E5 differently (a sidecar + WS rather than an in-process composition root).
- Ranking: develop >> feat/qursor-core > hai-runtime-extraction (in code). Only hai-runtime holds unique *ideas* (docs) not in develop.

---

## 9. Implemented vs documented vs planned (quick ledger)

- IMPL: core sidecar + WS v1 + binary frames + vt100 snapshot; Windows survival + tray + idle exit; idle suspend (Windows); update suspend (all OS); SSH/SFTP/tunnels/tmux persistence; vault in core; policy; delegations; per-session MCP + hooks; IDE bridge in core; sibling-core notice (#11).
- DOC only: capability/feature negotiation (fields exist, ignored); `keepTerminals:true`; "copy per version"/two cores draining (design §6); additive-only migrations; multi-host client (signature exists, hardwired `local`); `host` field on sessions in types (always `local`).
- PLAN/open issues: #12 Unix process-group kill; #16 survival on macOS/Linux; #20 Unix test runs; #21 alacritty_terminal snapshot; #23 update without stopping; #24 flaky client tests; #7 macOS/Linux never verified (P9 numbers Windows-only); phase 2 (server core, systemd, core migrates, vault without keychain, routines in core, disk ops via core, transport/pairing). Gemini adapter: roadmap only.

## 10. Risks worth flagging

1. **macOS/Linux are untested for the whole core path** (#7, #20): all P9 figures and plan 2/3 QA are Windows-only. Any herdr evaluation on Linux starts from an unverified baseline.
2. Core accepts any `protocolVersion` in hello (`client.rs:162`) — version skew between app and a herdr-wrapped or remote core is undetected server-side.
3. Two-process writers on one WAL DB with app-only migrations; a server core cannot start without an app having migrated (exit 4).
4. MCP/IDE/hook endpoints are tied to the core process lifetime; any design where PTYs outlive qursor-core breaks agents' tool access unless these move too.
5. Routines only fire with the window open (app-side scheduler).
6. `core.json` (with the secret) is readable by agents running as the same user (handoff "I file del core sono leggibili dagli agenti").
