> **Sintesi (it).** Paseo (Apache-2.0 dalla 0.7.0; prima AGPL) è il riferimento del proprietario.
> Daemon Node con *terminal worker* staccato che tiene i PTY vivi durante riavvii e aggiornamenti: stessa
> idea degli holder di Herdr. Trasporti: diretto su loopback, tunnel SSH (`ssh -W`), Tailscale, relay
> cifrato Noise NK. Gli agenti girano con canali strutturati (Agent SDK, app-server, ACP), non nella TUI.
> Il resto del documento è il rapporto di analisi originale, in inglese.

# 05 — Paseo (getpaseo/paseo) analysis for Qursor "phase 2: qursor-core on a server"

Source: `getpaseo/paseo` @ `7924d86621f60b09444feb11cbe3f28e26df2ea6` (2026-12-04, v0.19.1; shallow clone, 50 commits visible),
plus `getpaseo/paseo-relay` @ `74de39d0498525436fababc49868ddebac6f8d2e` (shallow-cloned read-only into
`scratchpad/ext/paseo-relay-clone/r`). Source code was primary; docs used where they explain intent.
Paths below are relative to the paseo repo root unless prefixed `relay:`.

---

## 1. Daemon architecture and language

- **TypeScript on Node.js** (>= 22.16.0 since 0.19.0, CHANGELOG "Breaking"). Package `packages/server`
  (`@getpaseo/server`, bin `paseo-server`). Uses `ws`, `express`, `node-pty 1.2.0-beta`,
  `@xterm/headless 6` + `@xterm/addon-serialize`, `bcryptjs`, SQLite (`$PASEO_HOME/paseo.db`),
  `@anthropic-ai/claude-agent-sdk` (`packages/server/package.json`).
- **Clients**: Expo app (iOS/Android/web, `packages/app`), Electron desktop (`packages/desktop`, wraps the
  web app and manages a local daemon), Commander CLI (`packages/cli`), SDK (`packages/client`).
  All speak one WebSocket protocol defined in `packages/protocol/src/messages.ts` (9 185 lines, zod).
- **Process tree** (`docs/terminal-worker.md`, `packages/server/scripts/supervisor.ts`):
  ```
  supervisor (paseo.pid) ──fork/IPC──► daemon worker ──► launcher ──► terminal worker ──► PTYs
                                                        (exits)     (re-parented to init)
  ```
  - `scripts/supervisor.ts` forks the daemon worker (`src/server/daemon-worker.ts`) with an IPC channel,
    1 s heartbeat (`WORKER_HEARTBEAT_INTERVAL_MS`), 10 s termination grace, lifecycle messages
    `paseo:ready | paseo:restart | paseo:shutdown {keepTerminals}`. It alone publishes the bound endpoint in
    `$PASEO_HOME/paseo.pid` (`src/server/pid-lock.ts`). `paseo daemon restart` = supervisor respawns
    the worker (rereads config, keeps launch env); it never replaces the supervisor binary itself.
  - Worker is spawned `detached` on POSIX so "providers stay alive until the worker has captured restart
    recovery" (comment in `spawnWorker`).
- **Storage** under `$PASEO_HOME` (default `~/.paseo`): `agents/*.json`, `paseo.db`, `projects/*.json`,
  `config.json` (bcrypt password hash), `daemon-keypair.json`, `push-tokens.json`, `hosts.json`, `paseo.pid`,
  `daemon.log` (`docs/architecture.md` § Storage).
- **Authorization**: principals + additive semantic permissions (`daemon.read/manage`, `tunnel.manage`,
  `access.manage`, `workspace.read/write/manage`, `automation.manage`, `hub.execute`) — `docs/permissions.md`,
  `src/server/authorization/`. Terminals and agents share `workspace.write` on purpose ("separate write
  permissions would claim an isolation boundary the daemon cannot enforce").

## 2. The detached terminal worker

Code: `packages/server/src/terminal/terminal-worker-*.ts`, `worker-terminal-manager.ts`; doc `docs/terminal-worker.md`.

**How it survives restart/crash/update**
- Launch: `terminal-worker-launch.ts:launchTerminalWorker` runs `terminal-worker-process.ts --launch`
  (`runLauncher`): the launcher spawns the real worker `detached`, waits for `ready` on fd 3, prints the pid and
  exits, so the worker is re-parented to init and **leaves the daemon's process tree** — required because the
  supervisor's forced kill uses `tree-kill` (walks ppids).
- Loss of the daemon = "no controller", not exit. PTYs keep running, events are dropped, the headless xterm keeps
  screen + 10 000 rows of history for the next daemon's `listTerminals`/replay.
- Worker exits only when: no controller **and** no terminals (`runWorker → exitIfIdle`), on `shutdown`, on
  SIGTERM (kills its terminals), or when its record file disappears.
- **Runs from its own copy** (`terminal-worker-runtime.ts:prepareTerminalWorkerRuntime`): the worker is an
  esbuild bundle (`packages/server/scripts/build-terminal-worker.mjs`, only `node-pty` external) copied with
  node-pty's native build and shell integration into `$PASEO_HOME/terminal-worker/<version>-<hash>/`, so an
  npm/desktop update that replaces the install cannot break `spawn-helper` for the running worker.
  `pruneTerminalWorkerRuntimes` deletes copies no record names.
- Stop reasons carry `keepTerminals`; self-update restart sets `keepTerminals: true`
  (`src/server/session/daemon/daemon-self-update-session-controller.ts`); SIGTERM always means "close".
  Desktop updates use `daemon stop --keep-terminals` on macOS/Linux; on Windows every desktop stop closes
  terminals (a surviving `Paseo.exe` would lock the NSIS install dir).
- Out of scope: survival across reboot (old-boot records retired without signalling).

**IPC daemon ↔ worker**
- Local Unix socket (named pipe on Windows), one controller at a time. Frames: **4-byte BE length +
  `v8.serialize`** (`terminal-worker-frames.ts:encodeFrame/FrameDecoder`, 256 MiB cap).
- Auth: `$PASEO_HOME/terminal-worker/<pid>.json` record (0600 in 0700 dir: pid, protocol version, socket path,
  **random secret**, runtime copy, terminal programs) — `terminal-worker-record.ts`. First frame must be
  `hello{secret}` (`terminal-worker-process.ts:isHello/secretMatches`), else close. Socket-path byte budget
  fallback to `/tmp/paseo-<uid>/` (`terminal-worker-socket-path.ts`).
- Requests (`terminal-worker-protocol.ts:TerminalWorkerRequest`): `createTerminal, registerCwdEnv, setActivity,
  clearAttention, killTerminal, killTerminalAndWait, replayTerminal, captureTerminal, listTerminals, shutdown,
  send`; events: `terminalReplay, terminalCreated, terminalMessage, terminalExit, terminalTitleChange,
  terminalCommandFinished, terminalActivityChange`.
- Backpressure: >4 MiB backed-up live traffic on the worker socket disconnects the stalled controller; it
  reconnects, adopts sessions and requests fresh replay. Replay = begin(meta)/data(≤64 KiB chunks)/end, captured
  synchronously after flushing the output coalescer.
- Kill path always ends in `terminal-worker-reaper.ts:reapTerminalWorkers` (the only code that signals terminal
  processes without a connected daemon; Linux walks sessions + `PASEO_TERMINAL_ID` env; writes
  `closing-<recordId>.json` when it cannot confirm).

**State kept in the worker**: live PTYs, a headless xterm per terminal (screen + 10k rows), input-mode tracker
(Kitty/Win32/SGR mouse), title, activity/attention, cwd env registrations, per-terminal `baseEnv`/`paseoCliPath`.

**Versioning**: `TERMINAL_WORKER_PROTOCOL_VERSION = 7`; `classifyTerminalWorkerProtocol` → `current | previous
| obsolete | newer`. Current: adopt. Previous (N-1): adopt **to drain** (keeps terminals, takes no new ones).
≤N-2: shut down. Newer/unreadable: leave running, report `terminal_worker_incompatible`. Never >2 workers
(`terminal-worker-pool.ts:createTerminalWorkerPool`). The **frozen envelope** (framing, hello/helloAck,
`listTerminals` info fields, `shutdown`) never changes, so any daemon can close any worker.

## 3. Protocol versioning and compatibility

- `WS_PROTOCOL_VERSION = 1` (`src/server/websocket-server.ts:597`) — the integer is essentially frozen;
  evolution is by **capabilities**: client advertises `CLIENT_CAPS` in `hello`
  (`packages/protocol/src/client-capabilities.ts`), daemon advertises `server_info.features.*`.
  Close codes 4001 hello timeout / 4002 invalid hello / 4003 incompatible protocol; optional `hello.rejected`
  frame only to clients that advertise `hello_rejection` (`docs/protocol-compatibility.md`).
- Rules (`docs/protocol-compatibility.md`, `docs/architecture.md` § Compatibility rules):
  append-only schemas; new fields `.optional()`; never narrow; no `.strict()` on wire objects
  (`packages/protocol/tests/validation/evolvability.test.ts` audits); unknown list variants dropped per element
  (`packages/protocol/src/validation/unknown-variants.ts:safeParseSkippingUnknownVariants`); new enum values
  gated at serialization with `session.supports(CLIENT_CAPS.x)`; capabilities are per physical socket.
- **Feature contract**: features gated once on a capability; **no fallback paths** for old daemons — "update the
  host". Established requests must keep working.
- Every shim tagged `// COMPAT(name): added in vX, remove after <date>` — ~768 tags across protocol/server/
  client/app; `rg "COMPAT\("` is the cleanup backlog.
- Two questions per schema change: does a 6-month-old app parse it; does a 6-month-old daemon satisfy the app.
- RPC naming: dotted `domain.verb.request/.response` (`docs/rpc-namespacing.md`); legacy flat names remain.
- Binary: terminal opcodes `0x01 Output, 0x02 Input, 0x03 Resize, 0x04 Snapshot`, 1-byte slot; restore
  `0x05`; generic chunking opcode `0x31` negotiated by `binary_chunking_v1`; 100 MiB logical limit; 8 MiB
  per-socket outbound high-water → socket terminated; app-level JSON ping/pong every 10 s, two misses = dead.
- Idempotent creation journal (`src/server/creation/`, `idempotencyKey`, message IDs,
  `agent_request_outcome_unknown`) so retries after lost acks never duplicate work.

## 4. Transports

| Transport | Mechanism (code) |
|---|---|
| Direct | Default `127.0.0.1:6767`; also Unix socket / Windows pipe (CLI). Host-header allowlist `daemon.hostnames` against DNS rebinding; loopback origin restricted to localhost/127.0.0.1/::1 (0.19.0). `/api/health` unauthenticated. |
| Password | bcrypt hash in `config.json` (`src/server/auth.ts`, `session-admission-auth.ts`, bcryptjs). HTTP `Authorization: Bearer`, WS hello credential; relay clients send it inside E2EE. |
| Relay | Daemon dials out (`src/server/relay-transport.ts`, `relay-runtime.ts`). Relay URL roles: `role=server` (control, one per serverId), `role=server&connectionId=` (per-client data socket), `role=client&connectionId=` (v2, `packages/relay/src/cloudflare-adapter.ts`, `CURRENT_RELAY_PROTOCOL_VERSION = "2"` in `packages/protocol/src/daemon-endpoints.ts`). Default `relay.paseo.sh:443`; relay **off until pairing consent**. |
| Relay E2EE | `Noise_NK_25519_ChaChaPoly_SHA256`, prologue `paseo-relay-e2ee/1`, own Noise impl on `@noble/*` checked against vendored vectors (`packages/relay/src/noise/`). Msg1 inside `e2ee_hello`, msg2 inside `e2ee_ready`; records `kind‖flags‖u32 totalLen‖data` chunked ≤65 513 B (`protected-records.ts`); entry points `openClientSecureChannel/openDaemonSecureChannel` (`secure-channel.ts`). Legacy NaCl box (`encrypted-channel.ts`) refused by default since 0.19.0 (`daemon.relay.requireProtectedSecurity`). Client pins `minimumSecurityMode: protected` per daemon key; `4002`/`4003` client close codes. Doc: `docs/relay-endpoint-security.md`. |
| SSH | `ssh -o BatchMode=yes … -W 127.0.0.1:<daemonPort> host` stdio forward (`packages/protocol/src/ssh-transport.ts`; `packages/client/src/node/ssh-tunnel.ts`, `packages/desktop/src/daemon/ssh-proxy.ts`). Reaches an already-running daemon only; never installs/starts it; key-based only. URI `ssh://user@host:port?daemonPort=`. |
| Tailscale | Not an integration library: daemon detects `tailscale*` interfaces / addresses (`src/server/listeners.ts:inspectTailscaleNetwork`) and adds an extra listener on the tailnet IP (`daemon.tailscale.set.request` → `DaemonConfigStore.setTailscaleEnabled`). Client adds it as a plain direct connection. |

Production relay = separate repo **`getpaseo/paseo-relay`** (exists; `git ls-remote` OK). Elixir/OTP (Cowboy/Ranch),
~3.8k lines, distributed with session-home placement, rerouting via header, backpressure/ingress budgets,
drain mode, Docker image; Apache-2.0. The in-monorepo `packages/relay` holds the E2EE library plus a **legacy
Cloudflare Durable Object relay** (`wrangler.toml`, "retained as legacy code and is not deployed",
`docs/architecture.md`). The relay is untrusted/zero-knowledge.

## 5. Pairing and host identity

- `src/server/daemon-keypair.ts:loadOrCreateDaemonKeyPair` — X25519 keypair `daemon-keypair.json` (`v: 2`, 0600,
  atomic write). Same key is the Noise NK static key ("no second daemon identity"). Note: on parse failure it
  **silently regenerates** (logs a warning) — which is exactly what triggers the client warning below.
- `src/server/pairing-offer.ts:generateLocalPairingOffer` → `createConnectionOfferV2({serverId, daemonPublicKeyB64,
  relay, minimumSecurityMode})`, encoded into `https://app.paseo.sh/#offer=...` (fragment never sent to server),
  rendered as terminal QR (`pairing-qr.ts`). Also `relay://endpoint/serverId?key=&ssl=&security=&password=`
  URIs (`daemon-endpoints.ts:serializeRelayConnectionUri`). `serverId` from `server-id.ts`.
- Identity-changed warning: `packages/app/src/runtime/host-confirmation.ts:describeLink` → `newHost |
  changedConnection | keyChanged`. `keyChanged` = same serverId, different daemon key; UI "Host identity
  changed … if you reset Paseo on that machine, or if someone is trying to impersonate your host", shows saved
  vs new key fingerprints (first/last 8 chars grouped), replacing clears the saved password.
- Pairing invitations (per `docs/permissions.md`) are expiring single-use exchanges creating a principal+credential.

## 6. Install / run as a service (Linux)

- Install: `npm install -g @getpaseo/cli` (or Desktop bundles its own daemon). `paseo daemon start`
  (background supervisor), `paseo daemon run` (foreground, for service managers/containers), `stop/restart/
  status/reload/pair/set-password` (`public-docs/cli.md` § Daemon management).
- **No `paseo daemon install-service` and no shipped systemd unit for generic Linux.** The only systemd unit is
  the **NixOS module** `nix/module.nix` (`systemd.services.paseo`: `Type=simple`, `ExecStart=paseo-server
  [--no-relay]`, `Restart=on-failure`, `RestartSec=5`, `PASEO_HOME`, `PASEO_LISTEN`, dedicated `paseo` user,
  PATH including home-manager profiles so `claude`/`codex` are found, tmpfiles `0700` dataDir).
- Docker: `ghcr.io/getpaseo/paseo` (`docker/`, `docs/docker.md`, `public-docs/docker.md`): non-root `paseo` user,
  `0.0.0.0:6767`, bundled web UI (`PASEO_WEB_UI_ENABLED=true`), `PASEO_PASSWORD`, `PASEO_HOSTNAMES`, volumes
  `/home/paseo` (state + `.claude`/`.codex` creds) and `/workspace`. Agent CLIs **not** in the base image; you
  build a child image or `docker exec -it --user paseo paseo claude` to log in once.
- Daemon honours `HTTPS_PROXY/NO_PROXY` for its outbound links.

## 7. Idle behaviour

- Daemon: long-running; no idle self-shutdown.
- Terminal worker: exits only when no controller and no terminals (`exitIfIdle`).
- Agents: idle resumable provider runtimes are collected after **1 h** without activity (checked each minute),
  keeping identity/timeline/provider session; next prompt resumes (`agents.idleRuntimeCleanup`,
  `docs/agent-lifecycle.md` § Runtime residency).
- Restart recovery of running agents is opt-in (`agents.resumeOnStartup`, sends "Resume working.").
  Agent provider processes (unlike terminals) do **not** survive a daemon restart; they are resumed.

## 8. Updates flow

- Channels Stable/Beta, semver with `-beta.N` (`public-docs/updates.md`). Desktop: staged 18 h rollout, 24 h
  cool-down between updates, urgent fixes skip. CLI: `npm i -g @getpaseo/cli[@beta]`.
- Remote daemon self-update RPC `daemon.update.request` → `src/server/session/daemon/daemon-self-updater.ts:
  DaemonSelfUpdater.update`: refuses desktop-managed daemons, validates the npm global install origin
  (`install-origin.ts`), runs `npm install -g` latest, then the controller emits a `restart` lifecycle intent
  with `keepTerminals: true`. Supervisor code itself is only replaced by a full relaunch.
- Version skew between app and daemon is normal and handled by §3 rules; terminal worker by §2 drain rules.

## 9. File / git / workspace RPCs (from `packages/protocol/src/messages.ts`)

- **Files**: `fs.entry.create/delete/duplicate/rename`, `fs.file.write`, `fs.file.subscribe/unsubscribe`,
  `file_explorer_request`, `file.upload.request`, `file_download_token_request` (+ binary FileBegin/Chunk/End,
  256 KiB chunks), `directory_suggestions_request`, `open_in_editor_request`. Daemon state in `$PASEO_HOME`
  is blocked from client file access (0.19.0).
- **Git/checkout**: `checkout_status/commit/push/pull/merge/merge_from_base/switch_branch`, `checkout.diff.get`,
  `checkout.commits.list/file_diff`, `checkout.discard_changes`, `checkout.rename_branch`,
  `checkout.worktrees.list`, `stash_save/pop/list`, `subscribe_checkout_diff`, `diff.subscribe`,
  `validate_branch`, `branch_suggestions`; forge: `checkout_pr_create/merge/status`,
  `checkout.forge.set_auto_merge`, `pull_request_timeline`, `forge.search`, `github_search`.
- **Workspaces/projects**: `workspace.create/archive/title.set/pin.set/label.*/metadata.update/setup.run/
  script.start/stop/list/script.tunnel.open/close/recovery.inspect/restore/base_branch.set`,
  `create_paseo_worktree`, `paseo_worktree_list/archive`, `project.add/list/remove/rename/github.clone/
  create_directory/icon.*`.
- **Terminals**: `create/list/kill/capture/subscribe/unsubscribe_terminal(s)`, `terminal.rename`.
- **Daemon**: `daemon.get_status`, `daemon.config.reload`, `get/set_daemon_config`, `daemon.update`,
  `daemon.auth.password.set`, `daemon.get_pairing_offer`, `daemon.clients.list`, `daemon.tailscale.set`,
  `restart_server`, `shutdown_server`, `hosts.*` (connected hosts), `tunnel.*`, `plugin.*`, `hub.*`.
- Git state is a daemon-level directory-keyed store fed by refcounted watches (`workspace-git-service.ts`).

## 10. How agents are driven — structured, not TUI

`AgentClient` interface (`src/server/agent/agent-sdk-types.ts`), adapters in `src/server/agent/providers/`:
- **Claude**: `@anthropic-ai/claude-agent-sdk` (pinned 0.3.326) `query()` with `pathToClaudeCodeExecutable`
  = the user's installed `claude` binary resolved from PATH (`providers/claude/agent.ts:resolveInstalledClaude`,
  errors "Claude binary not found. Install Claude Code…"). Permission via SDK `canUseTool`.
- **Codex**: `codex app-server` JSON-RPC over stdio (`providers/codex-app-server-agent.ts`,
  `providers/codex/app-server-transport.ts`).
- Copilot / Cursor / generic: **ACP** (`acp-agent.ts`, `copilot-acp-agent.ts`, `cursor-acp-agent.ts`,
  `generic-acp-agent.ts`); OpenCode server; Pi RPC.
- Tool calls normalised to `ToolCallDetail`; timeline rows persisted in SQLite; Paseo tools injected natively or
  via an MCP endpoint `/mcp/agents`. **PTYs are for user terminals only**, not for driving agents.

## 11. Agent credentials

"Paseo does not manage API keys" — each provider uses its own login: Claude via `~/.claude/` OAuth (the user's
CLI login, read by the spawned `claude`), Codex via its own session/API key (`public-docs/security.md` § Agent
authentication; `docs/architecture.md` § Agent providers). In Docker, credentials live in `/home/paseo` and you
log in once with `docker exec`. Env vars like `ANTHROPIC_API_KEY` pass through.

## 12. Multi-host

- App: a **HostProfile** per `serverId` holding multiple connections `directTcp | directSocket | directPipe |
  remoteSsh | relay | routed` (`packages/app/src/types/host-connection.ts`); runtime picks among candidates.
- CLI: global `--host` (TCP, socket, pipe, `ssh://`, pairing offer) or `--home`; `PASEO_HOST`/`PASEO_HOME`;
  conflicting selectors → `TARGET_AMBIGUOUS`; no default-port fallback (`public-docs/cli.md`).
- **Connected hosts** (`docs/connected-hosts.md`, `src/server/connected-hosts/`): daemon A stores B in
  `hosts.json` (0600) and multiplexes routed sessions to B over one physical link (`hosts.route.*`), with pinned
  identity, so agents on A can create/prompt agents on B (`serverId` parameter on agent MCP tools).

## 13. Push notifications

Daemon-originated, via **Expo push** (`src/server/push/push-service.ts`, `EXPO_PUSH_URL =
"https://exp.host/--/api/v2/push/send"`), tokens in `push-tokens.json`, per-token preferences
(`register_push_token`, gated on `features.pushNotificationPreferences`). Desktop/web use local OS
notifications. Payload `{serverId, workspaceId, agentId, reason}` (`docs/notifications.md`).

## 14. Hub (`docs/hub.md`)

Optional, opt-in **Paseo Hub** (`hub.paseo.sh`, consumer code in closed "Paseo Cloud"): `paseo hub connect`
enrolls the daemon with a one-time token; daemon keeps its own relationship credential and maintains a
**direct outbound WebSocket** to Hub (never via relay). Default zero authority; `hub.execute` lets GitHub/
Slack/Discord/Linear triggers create workspaces and run agents. `4403` close = permanent revocation.
Idempotent creation/message receipts. Hub wire schemas are duplicated in Cloud (no runtime dependency).
Not relevant to Qursor phase 2 except as an example of "daemon dials out to a coordinator".

## 15. Licensing

- Root `LICENSE`: "Copyright (c) 2025-present Mohamed Boudra. Portions … : third-party components remain under
  their own licenses; **except for those, Paseo is licensed under Apache-2.0**" + full Apache text. The
  "Portions" clause is only the third-party carve-out — **there is no AGPL or FSL part today**.
- History: relicensed to Apache-2.0 in **v0.7.0 (2026-08-31, PR #3944)**; earlier releases were AGPL
  (CHANGELOG: "Fixed Nix packages reporting the AGPL license instead of Apache-2.0", #7415). Code taken
  from pre-0.7.0 tags stays AGPL — only take from current `main`.
- Per package: `server, protocol, client, relay, cli, desktop, plugin, highlight, workflows` = Apache-2.0
  (own LICENSE copies); `expo-two-way-audio`, `react-native-enriched-markdown` = **MIT** (vendored forks);
  `highlight/src/astro`, `highlight/src/hcl` = MIT third-party grammars; `app`, `website` declare none
  (covered by root Apache).
- `paseo-relay` repo: **Apache-2.0**.
- Qursor is **MIT**. Apache-2.0 code can be incorporated into an MIT project: keep the Apache LICENSE and
  copyright notice for copied files, mark modifications, carry any NOTICE (none present). The patent grant is a
  bonus. So **yes, Qursor may reuse relay and protocol code**, and may self-host `paseo-relay` unchanged.
  Do not point Qursor at `relay.paseo.sh` / `app.paseo.sh` (their operated service, not a license grant).
  Practical caveat: Paseo is TS/Elixir, Qursor core is Rust — reuse is mostly design + wire format, not files.

## 16. Maturity

- v0.1.1 2026-02-11 → v0.19.1 2026-12-03; 155 changelog entries; ~296 tags (219 non-beta) on the remote;
  PR numbers up to #12026 (very high, bot-assisted throughput: in the visible 50 commits, `paseo-bot[bot]` 23,
  Mohamed Boudra 15, 7 others).
- ~470 distinct `@handles` credited in CHANGELOG — a large outside contributor base, but a single owner.
- Very heavy testing culture (e2e against real daemon/relay, Noise vectors, protocol evolvability audits).
- Relay repo: single author (+1), active Jul–Nov 2026.
- GitHub API stats (stars, releases) unavailable in this session (gh access denied).

---

## Conclusions for Qursor

### Copy (design)
1. **Separate PTY-holder process that outlives the core**, launched via a short-lived launcher so it is
   re-parented to init; "no controller" ≠ exit; exits only when no controller and no terminals; explicit
   `keepTerminals` stop reason (SIGTERM = close, update/restart = keep).
2. **Record file + random secret + 0600 socket in 0700 dir**; first frame must be authenticated hello.
3. **Frozen envelope** (framing, hello/ack, list, shutdown) + numbered holder protocol with **N-1 drain**
   and max two holders; leave newer holders alone.
4. **Holder runs from a versioned private copy** so package upgrades never break a running holder.
   For a Rust single binary: copy the holder binary to `$QURSOR_HOME/holder/<ver>-<hash>/` before exec.
5. Headless terminal model in the holder (screen + bounded scrollback) with chunked replay begin/data/end;
   drop stalled controller at a byte budget rather than buffering unbounded.
6. Supervisor ⇄ worker split with published endpoint in a pid file; `run` (foreground for systemd/Docker) vs
   `start` (background).
7. Wire compatibility discipline: integer version frozen, **capabilities in hello / features in server_info**,
   append-only optional fields, unknown-variant skipping, gated new enum values, `COMPAT(...)` dated tags,
   "no fallback paths, update the host".
8. Transports: localhost default; password (bcrypt) for any non-loopback bind; **SSH via `ssh -W 127.0.0.1:port`
   with BatchMode** (zero server config); Tailscale = just bind an extra listener on the tailnet IP;
   relay optional, off until pairing consent, untrusted, Noise NK keyed to a persistent X25519 host key
   distributed by QR/link fragment; client pins protected mode and warns on **host identity changed**.
9. Agents driven through structured channels (Claude Agent SDK with the user's own `claude` binary and
   `~/.claude` login; `codex app-server`; ACP) — not by scraping the TUI. Never manage provider keys.
10. Idle agent runtime GC (1 h) with durable resume; idempotency keys on create/send.

### Reuse (code, license-permitting — Apache-2.0 → MIT OK with notices)
- **Self-host `getpaseo/paseo-relay` (Elixir) as-is** if Qursor adopts the Paseo relay wire protocol (v2 roles
  `server`/`server+connectionId`/`client+connectionId`) — the cheapest path to a relay.
- **Noise NK mapping and record format** (`packages/relay/src/secure-channel.ts`, `protected-records.ts`,
  `noise/` + vendored test vectors): port to Rust using `snow` (same pattern/prologue) and reuse the fixtures for
  cross-checks. Wire-compatible E2EE would even let Qursor interoperate with that relay.
- Protocol schemas (`packages/protocol`) only as reference; Qursor hand-mirrors types (no codegen rule).
- Take only from post-0.7.0 code (pre-0.7.0 is AGPL).

### Paseo terminal worker vs herdr-core holder
Conceptually the **same pattern**: a long-lived PTY owner separate from the restartable "brain", local socket,
reconnect + replay, terminals survive core crash/restart/update, not reboot. Differences:
- Paseo's worker is **smart**: it keeps a full headless xterm (screen + 10k rows, input modes, titles, activity)
  and serves ANSI replay itself, so the daemon is stateless about terminal screens. A minimal holder that only
  keeps fds/raw ring buffer pushes emulation into the core and loses screen fidelity across core restarts.
- Paseo invests heavily in **version skew between worker and daemon** (frozen envelope, N-1 drain, two-worker
  cap, running from a copied runtime) — needed because Node installs get replaced under a running worker. A Rust
  holder needs the same rules if core and holder can be upgraded independently.
- Paseo's worker authenticates with a per-record secret and is reaped by a dedicated reaper with process-session
  walks; agent processes are **not** held (they are resumed via provider sessions), only user terminals.
- Paseo does not do fd passing (SCM_RIGHTS); the worker owns PTYs for life. Same as a holder design.
Recommendation: for qursor-core on a server, keep a herdr-style holder but give it Paseo's guarantees:
launcher/re-parent, record+secret, frozen envelope + N-1 drain, versioned private binary copy, headless
terminal state for replay, explicit keepTerminals stop reasons, and a single reaper for kill paths.
