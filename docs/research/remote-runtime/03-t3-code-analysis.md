> **Sintesi (it).** T3 Code (MIT, Node + Effect-TS) guida gli agenti solo con i protocolli strutturati
> (Claude Agent SDK, `codex app-server`, `opencode serve`), mai con la TUI in un PTY. Ha server headless,
> pairing, token per dispositivo, approvazioni persistite (`RuntimeRequest`). Le sessioni del provider
> non sopravvivono al riavvio del server: le riprende con "continue". Riutilizzabile per Qursor: idee e
> schemi (modello delle approvazioni, ripresa da numero di sequenza), non codice.
> Il resto del documento è il rapporto di analisi originale, in inglese.

# T3 Code — analysis for Qursor IDE

Repo: `pingdotgg/t3code`, SHA `1876a9ee92e8679f32ebd8726d21f543dfe72f35` (2026-12-04). Read-only study; paths below are relative to the repo root. Source code was primary; `docs/internals/*` used as a map and verified against code.

## TL;DR

- T3 Code is a **structured-first "control plane for coding agents"**: one Node/Effect server per machine owns provider processes, terminals, git and an SQLite event store; desktop (Electron 44), web (`app.t3.codes`) and iOS/Android apps are thin clients over an authenticated **Effect RPC over WebSocket** API.
- Agents are driven through **their structured protocols, never a PTY**: Claude via `@anthropic-ai/claude-agent-sdk` (which runs the `claude` binary), Codex via `codex app-server` JSON-RPC over stdio, OpenCode via `opencode serve` HTTP SDK, plus Cursor SDK, Antigravity, Kiro, Pi, Muse, fx and any ACP agent.
- It **does** run headless on a VPS (`t3 serve` / `t3 service install`, systemd user unit), with pairing, scoped DPoP-bound sessions, Tailscale, desktop-managed SSH, and a Cloudflare-tunnel relay ("T3 Connect").
- Sessions survive **client** disconnect (server owns them). They do **not** survive **server** restart as live processes: on startup, in-flight turns are interrupted, pending approvals are marked `expired`/`not_resumable`, and the server optionally sends a "Continue where you left off" prompt on the resumed native thread.
- MIT code, but **aggressive trademark policy**, opt-out telemetry, and an enormous codebase (~360k LOC server non-test TS, ~570k LOC web, ~34k LOC contracts) moving at very high velocity (PR numbers ~#49 000, 10+ authors/day, nightlies every ≥6 h, version 0.1.13). Not something to vendor.
- Best takeaways for Qursor: **protocol ideas and schemas, not code** — the runtime-request (approval) model, the capability-honesty rules for adapters, the command → event → projection + outbox split, `afterSequence` resumable subscriptions, and the observation that **Codex's app-server protocol schema is upstream Rust** (`openai/codex` `codex-rs/app-server-protocol`), directly consumable from Qursor's Rust core.

## 1. Client/server separation

- `docs/internals/01_architecture.md` states the boundary: the server (`apps/server`) "owns provider processes, terminals, Git, checkpoints, durable state, and project files"; clients never substitute their own filesystem or credentials.
- `apps/server` — Node 26 (`package.json` `engines.node = 26.13.1`), Effect-TS throughout, published to npm as `t3` (`apps/server/package.json` `bin.t3`). ~360k lines of non-test TS under `apps/server/src`.
- `apps/web` — React web client (also served by the server and hosted at `app.t3.codes`).
- `apps/desktop` — Electron 44 shell that **bundles a server** but whose renderer still talks to it over the same RPC boundary (`01_architecture.md` "The desktop app bundles a server, but its renderer follows the same boundary"). Closing the last window stops the bundled server (`docs/user/remote-access.md`); the background service is the unattended path.
- `apps/mobile` — React Native client.
- `packages/client-runtime` — shared connection supervisor/registry/state for all clients (`packages/client-runtime/src/connection/supervisor.ts`, `.../registry.ts`, `.../state/threads.ts`).
- `packages/contracts` — the typed wire boundary (Effect Schema). `packages/provider-*` — per-provider adapters behind `packages/provider-core/src/server/ProviderAdapter.ts`.

## 2. RPC protocol

- **Transport:** a single WebSocket route `GET /ws` registered in `apps/server/src/ws.ts` (bottom of file, `HttpRouter.add("GET", "/ws", ...)`). It uses `RpcServer.makeProtocolWithHttpEffectWebsocket` + `RpcServer.make(ServerWsRpcGroup, ...)` with `RpcSerialization.layerJson` from `effect/rpc`. So: **Effect RPC (JSON) over WebSocket**, with heartbeat (`apps/server/src/socketHeartbeat.ts`, `withSocketHeartbeat`) and optional large-frame splitting (`splitLargeSocketFrames`).
- **Schema:** `packages/contracts/src/rpc.ts` defines `WS_METHODS` and ~268 `Rpc.make(...)` entries grouped in `WsRpcGroup` (`rpc.ts:2607`). Orchestration methods are in `packages/contracts/src/orchestrationV2.ts` (`ORCHESTRATION_V2_WS_METHODS` at :4294: `dispatchCommand`, `subscribeShell`, `subscribeThread`, `subscribeCommandOutput`, `launchThread`, `getThreadProjection`, `forceStopThread`, ...).
- **Versioning:** `ORCHESTRATION_PROTOCOL_VERSION = 2` (`packages/contracts/src/environment.ts:14`), sent as a query param; an incompatible client gets HTTP 426 `orchestration_protocol_incompatible` (`ws.ts`, `/ws` handler). Feature negotiation via `CLIENT_CAPABILITIES_QUERY_PARAM` (e.g. `settingsSecretReferences`, `httpUsageLimitSources`). Remote servers "outlive client releases" and negotiate capabilities rather than assuming parity (`docs/internals/05_remote.md`).
- **Per-RPC authorization:** the socket handshake grants nothing by itself; `RpcAuthorization.layer(session.scopes, ...)` checks each method's declared scope (`apps/server/src/auth/RpcAuthorization.ts`, wired in `ws.ts`).
- Separate HTTP routes for snapshots, attachments, `/mcp` (outside agents via OAuth/PKCE, `apps/server/src/auth/McpOAuth.ts`), preview tunnels, etc.

## 3. Event model (event sourcing, partial)

- **Commands** — `OrchestrationV2Command` union (`orchestrationV2.ts:3437`): `thread.create`, `thread.stop`, `runtime-request.respond` (:3889), `checkpoint.rollback`, ... plus server-only `OrchestrationV2InternalCommand` (:3989) such as `run.output.submit`, `runtime-request.delivery.fail`.
- **Domain events** — `OrchestrationV2DomainEvent` union (`orchestrationV2.ts:2303`): `thread.*` (created/archived/settled/pinned/runtime-mode-updated/provider-switched...), `run.created/updated`, `run-attempt.*`, `node.updated` (execution tree), `subagent.updated`, `provider-session.attached/updated/detached`, `provider-thread.updated`, `provider-turn.updated`, `runtime-request.updated`, `message.updated`, turn items, etc.
- **Decider + sink + outbox:** `apps/server/src/orchestration-v2/Orchestrator.ts` serializes commands and decides events without I/O; `EventSink.ts` (`EventSinkV2`, `sql.withTransaction` at :915/:981/:1173) commits events, **persisted projections**, command receipts (`CommandReceiptStore.ts`) and outbox effects in **one SQLite transaction**; `EffectWorker.ts` / `EffectOutbox.ts` run side effects after commit and feed results back as commands.
- **Not pure event sourcing:** "The event log retains only a bounded replay window, so projections cannot be rebuilt from scratch from the log" (`01_architecture.md`). Projections (`ProjectionStore.ts`) are the source of truth; the log is for replay to subscribers.
- **Provider-side events** are a separate, smaller vocabulary: `ProviderAdapterV2Event` (`packages/provider-core/src/server/ProviderAdapter.ts` ~:99–253): `provider_session.updated`, `provider_turn.updated`, `node.updated`, `message.updated`, `turn_item.updated`, `steer.updated`, `background_work.updated/lost`, `command_output.delta`, `runtime_request.updated`, `plan.updated`, `turn.terminal {status, threadDisposition: reusable|broken}`. `ProviderEventIngestor.ts` maps them to domain events.

## 4. Provider adapters

Interface: `packages/provider-core/src/server/ProviderAdapter.ts` — open/close session, `ensureThread`, turn start/resume, `steer`, `interrupt`, runtime-request response, `readThreadSnapshot`, `rollbackThread`, `forkThread`, events `Stream`, MCP passthrough. Typed errors per operation (`ProviderAdapterSteerRunUnsupportedError`, `ProviderResumeUnsupportedError`, ...). Capabilities must be honest (`docs/internals/03_providers.md` "Declare only what the provider actually supports"; "Never emulate missing permission modes").

### Claude
- `apps/server/src/orchestration-v2/Adapters/ClaudeAdapterV2.ts` (16 618 lines). Imports `query` etc. from `@anthropic-ai/claude-agent-sdk` (`:71`; dep `^0.3.321` in `apps/server/package.json`). The SDK spawns the real `claude` binary in stream-json mode; T3 sets `pathToClaudeCodeExecutable`/`executableArgs` (`:1826–1843`, `:2779`), `permissionMode`, `resume: <nativeSessionId>` (`:2677`), and **always** installs `canUseTool` (`:13979`; rationale at `:1656`).
- Approvals: `canUseToolEffect` (`:13713`) builds a runtime-request artifact, stores a `Deferred` in `pendingRuntimeRequests`, emits `runtime_request.updated` and blocks the SDK callback until the user answers. `AskUserQuestion` becomes a `user_input` request.
- History/fork run in an isolated worker process (`runClaudeWorker`, `:1599`) because the SDK reads `CLAUDE_CONFIG_DIR` from `process.env`.
- Notable coexistence detail: `claudeTranscriptHasUnseenMessages` (`:1555`) detects messages appended by a **terminal `claude --resume`** on the same session file, i.e. T3 already handles a user driving the same Claude session from a TTY.

### Codex
- `apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts` (10 255 lines) over `packages/effect-codex-app-server` (Effect JSON-RPC client over child stdio: `src/client.ts` `layerChildProcess`, `src/protocol.ts`).
- Launch: `codex app-server [-c thread_unload_delay_secs=0]` (`apps/server/src/provider/codexLaunchArgs.ts:27`).
- Schemas are **generated** (`packages/effect-codex-app-server/scripts/generate.ts`) from JSON Schema in `openai/codex` `codex-rs/app-server-protocol` at pinned `UPSTREAM_REF` → `src/_generated/schema.gen.ts` (56 594 lines).
- Approvals: server-initiated requests handled with `client.handleServerRequest("item/commandExecution/requestApproval" | "item/fileChange/requestApproval" | "item/permissions/requestApproval" | legacy "execCommandApproval" | "applyPatchApproval", ...)` (`CodexAdapterV2.ts:6604–7003`).

### OpenCode
- `packages/provider-opencode`: spawns `opencode serve --hostname --port` (`src/server/OpenCodeRuntime.ts:632`) or `serve --service` (v2, `src/server/v2/OpenCode2Service.ts:70`) and talks via `@opencode-ai/sdk` / `@opencode/client`. A ref-counted owner with a 30 s idle TTL shares one server per directory (`src/server/OpenCodeServerOwner.ts`).

### Others
Cursor (`@cursor/sdk`), Antigravity, Kiro, Pi (RPC), Muse, fx, Grok Build, and generic ACP (`packages/effect-acp`, `packages/provider-acp`, `provider-acp-registry`). ACP is held to strict spec compliance (`03_providers.md`).

Testing: **replay fixtures recorded from real providers** (`apps/server/package.json` scripts `record:codex-replay`, `record:claude-replay`, ...; `packages/effect-codex-app-server/src/replay.ts`).

## 5. Structured interactions, threads, conversations

- Thread → Run → RunAttempt → ProviderTurn → execution `Node` tree (tools, subagents) → `TurnItem`s/`Message`s, all in `orchestrationV2.ts`. Steering mid-turn, queued runs (`QueuedRunOrder.ts`), forks (`ThreadForkService.ts`), imports of native CLI threads (`ThreadImportService.ts`, `importedNativeThread` in `thread.create`), checkpoints via hidden git refs with rollback coordinated with provider conversation rollback (`CheckpointRollbackService.ts`; architecture doc: reject revert before touching files if provider cannot roll back).
- Mid-thread provider/model switch with context handoff (`ProviderSwitchService.ts`, `ContextHandoffService.ts`), subagents, delegated tasks across machines, workflows, PR sync, scheduled tasks — far beyond Qursor's scope.

## 6. Approval handling (how approvals reach the UI)

1. Adapter receives the native request (Claude `canUseTool` callback / Codex `*/requestApproval` server request / ACP `session/request_permission`).
2. Adapter emits `runtime_request.updated` with an `OrchestrationV2RuntimeRequest` (`orchestrationV2.ts:1496`): `{id, nodeId, providerTurnId, nativeRequestRef, kind: command|file-read|file-change|mcp-elicitation|permission|dynamic_tool_call|user_input|auth_refresh, status: pending|resolved|expired|cancelled, responseCapability: live{providerSessionId}|message|not_resumable{reason}, decision?, feedback?, answers?}`. Decisions: `accept | acceptForSession | acceptAlways | decline | cancel` (`packages/contracts/src/providerPolicy.ts:58`), with native option IDs passed through unchanged (`03_providers.md`).
3. It is persisted as a `runtime-request.updated` domain event/projection and streamed to every subscribed client (desktop, web, phone — the README hero is "approve the next step from your phone").
4. Any client answers with the `runtime-request.respond` command (`orchestrationV2.ts:3889`) via `orchestration.dispatchCommand`; `RuntimeRequestService.ts` delivers it to the live adapter, which resolves the `Deferred`.
5. `responseCapability` is the honest part: if the provider process that asked is gone, the request is `not_resumable`; on restart, pending requests become `expired` (`ProviderRuntimeRecoveryService.ts:685–687`).

## 7. State sync and reconnection

- Clients take an HTTP snapshot, then `subscribeThread`/`subscribeShell` with `afterSequence` (`orchestrationV2.ts:4409`, `:4529–4558`); a gap the server cannot replay answers `snapshot-required`. History paging uses opaque cursors.
- `packages/client-runtime/src/connection/supervisor.ts` is the single retry owner (jittered capped backoff, probe-before-reconnect, mobile suspend handling) — `docs/internals/09_connection-runtime.md`.
- "Reconnection never auto-replays mutations — retry and idempotency belong to each operation"; commands carry `commandId` and the server keeps command receipts for idempotency.
- Terminals keep 5 000 lines / 8 MiB server-side scrollback across reconnects (`docs/user/terminal.md`, `apps/server/src/terminal/Manager.ts`, `OutputProtocol.ts`).

## 8. Remote access, auth, relay

- **Headless:** `t3 serve` (foreground) and `t3 service install` (systemd user service with lingering on Linux, launchd on macOS, Task Scheduler on Windows) — `docs/user/background-service.md`. Default bind localhost; `t3 up --lan` for LAN/Tailscale. `t3 service protect` adjusts OOM scoring.
- **Pairing:** one-time pairing links/QR (`t3 pair`), secret kept in URL fragment for hosted web (`apps/web/src/hostedPairing.ts`); `PairingGrantStore.ts`, `SessionStore.ts`, `EnvironmentAuth.ts`.
- **Sessions:** scoped (`orchestration:read`, `orchestration:operate`, `terminal:operate`, `filesystem:*`, `access:write`, ...), narrowing-only delegation, **DPoP-bound** tokens (`apps/server/src/auth/dpop.ts`), short-lived WS tickets so long-lived tokens never hit socket URLs, 30-day inactivity expiry (`docs/internals/04_environment-auth.md`).
- **Desktop-managed SSH:** downloads runtime to `~/.t3/runtime`, starts or reuses the server, forwards ports; stops the server on disconnect only if it started it (`packages/ssh/src/tunnel.ts`, `05_remote.md`).
- **T3 Connect relay:** Clerk identity + Cloudflare Worker (`infra/relay`, source included) brokers DPoP-bound bootstrap credentials; data goes over a **cloudflared tunnel** directly to the environment, relay not in the data path (`docs/internals/06_t3-connect.md`). Free tier 3 hosts; more with paid T3 Chat. Proprietary-hosted dependency in practice.
- Peer links between environments, guest share links (HMAC, not sessions), MCP OAuth for outside agents.

## 9. Persistence

- SQLite via Node's built-in `node:sqlite` (`packages/shared/src/nodeSqliteClient.ts:1`) behind `effect/sql` (`apps/server/src/persistence/Sqlite.ts`), ~160 migrations (`apps/server/src/persistence/Migrations/`), event store (`OrchestrationEventStore.ts`), persisted projections, command receipts, auth sessions, provider session runtime (`ProviderSessionRuntime.ts`).

## 10. Provider process lifecycle

- Owned by `ProviderSessionManager.ts`; processes are tied to **server** lifetime and an **idle timeout** (`idle_timeout`, `idleTimeoutFor`, `maxIdlePinMs`, :160/:669–677), not to client connections. A client closing does nothing to running turns.
- Server restart: `ProviderRuntimeRecoveryService.ts` reconciles projections, retires outbox effects tied to the lost process ("Effects tied to a lost provider process are retired on recovery rather than replayed"), expires pending requests, records cancelled background work (`RestartBackgroundNote.ts`) and, unless blocked (archived/snoozed/settled, loop guard `MAX_CONTINUATION_CHAIN = 3` within 5 min), sends `CONTINUE_PROMPT` "Continue where you left off..." on the resumed native thread (`RestartContinuation.ts`). So **conversation** survives (via native resume: `claude --resume`, Codex thread resume), the **process** does not.
- Terminals: node-pty (`terminal/NodePtyAdapter.ts`), SIGHUP→SIGTERM→SIGKILL escalation (`terminal/Manager.ts:2446–2487`).

## 11. Credentials: subscription vs API key

- "T3 Code does not resell tokens. It drives the agents you are already signed in to." (README). It runs the official binaries, so `claude auth login` / `codex login` subscription credentials are used; API keys/endpoint overrides are optional per-instance env vars (`docs/user/providers-claude.md:17,52`). It also implements Codex ChatGPT login flows itself (`apps/server/src/provider/CodexChatGptAuth.ts`, `CodexManagedRuntime.ts`).
- Note for Qursor: driving the Claude subscription through the **Agent SDK** in a third-party product is a different posture from running the interactive `claude` TUI in a PTY. Check Anthropic's current terms before relying on it; the PTY path is the conservative one.

## 12. License, trademark, maturity

- **License:** MIT, "Copyright (c) 2026 T3 Tools Inc." (`LICENSE`). Third-party notices in `third-party-licenses/`.
- **TRADEMARK.md:** MIT covers code only. "T3 Code", "T3 Connect", "T3 Tools", wordmark, icons, trade dress and domains are protected; forks must rebrand and state they are unofficial; enforcement language is explicit ("pursued to the full extent of the law"). Copying code is fine with MIT attribution; **never** reuse names, icons, or describe Qursor as T3-compatible in a way implying affiliation.
- **Maturity/velocity:** clone is shallow (50 commits, all within ~5 h on 2026-12-04, 10+ distinct authors; top: Julius Marminge 13, Victor 9, Wout Stiens 6). PR numbers ≈ #49 000. Version 0.1.13 (`apps/server/package.json`). Release pipeline: nightly every 30 min check, published when ≥6 h since the last (`docs/operations/03_release.md`), stable promoted from a nightly. GitHub API was unavailable from this session, so star count/release list were not verified.
- **Stability statements:** pre-1.0; "Beta is a product label"; orchestration protocol already at v2 with `orchestration-v2/legacy` and migration code; CONTRIBUTING: limited review capacity, features need an approved discussion. Expect internal APIs to churn weekly.
- **Telemetry:** on by default, opt-out (`T3CODE_TELEMETRY_ENABLED=false` / `DO_NOT_TRACK=1`, `docs/user/telemetry.md`); `ws.ts` records `feature.used` analytics per RPC. Incompatible with Qursor's no-telemetry rule — any borrowed code must not carry this.

## 13. What Qursor could reuse

Code (small, isolated, MIT, attribute):
- Practically **none of the TS runtime** — it is Effect-TS end to end; lifting even `effect-codex-app-server` drags in Effect, `effect/rpc`, Node. Adopting it means a second full TS runtime, which is the thing to avoid.
- Better: the **upstream sources** T3 itself depends on:
  - Codex: `openai/codex` `codex-rs/app-server-protocol` is a Rust crate with the JSON-RPC types (T3 generates its TS from its JSON Schema). Qursor's Rust core can depend on/vendor those types (Apache-2.0 upstream) and speak `codex app-server` natively.
  - Claude: the Agent SDK is a thin wrapper over `claude -p --input-format stream-json --output-format stream-json` with a permission-prompt control channel; Qursor can speak that from Rust without Node, or use `--permission-prompt-tool` via MCP. (Verify flags against the installed CLI; T3 uses the SDK so this was not exercised here.)
  - OpenCode: `opencode serve` HTTP API — trivially callable from Rust.
  - ACP (`agentclientprotocol`) has a Rust crate upstream; T3's strict-ACP stance is a good rule to copy.

Protocol ideas / schemas (re-express in `packages/types` + Rust serde, hand-mirrored per Qursor rules):
- **`RuntimeRequest`** shape: `kind`, `status`, `nativeRequestRef`, `responseCapability (live | message | not_resumable)`, decision set `accept | acceptForSession | acceptAlways | decline | cancel`, native option IDs passed through. This is exactly the "structured approval" object Qursor needs.
- **Capability-honesty rules** (`03_providers.md`): declare only what the provider supports; never fake a permission mode by auto-answering; every request must be declinable; startup phases from real protocol signals, not timers; gate Stop on turn-started; every terminal path settles open requests.
- **Command → event → projection + outbox in one SQLite transaction**, side effects after commit, `commandId` idempotency receipts, bounded replay window, `afterSequence` subscribe with `snapshot-required` on gaps. Qursor-core can do this in Rust with rusqlite in a fraction of the size.
- **Restart semantics**: be explicit that processes die with the runtime, pending approvals become `expired`, and resume is a new turn on the native session with a cautious "continue" prompt plus a loop guard. Even for PTY sessions this is the right honesty model if the core restarts.
- **Remote auth**: pairing link with secret in URL fragment, scoped narrowing-only sessions, short-lived WS tickets instead of tokens in URLs, DPoP binding, "routes are untrusted hints", never fall back to loopback, SSH launcher only stops a server it started.
- **Replay-fixture testing** of provider protocols recorded from real CLIs.

## 14. What would be a mistake to adopt

- Embedding or forking `apps/server` (Node 26 + Effect + Electron assumptions, 360k LOC, high churn) as Qursor's remote runtime — it duplicates qursor-core, violates the "no second TS runtime" goal and brings telemetry and T3 Connect coupling.
- Making the chat transcript the primary surface. Qursor is terminal-first; T3 is structured-only (it never runs the agent TUI in a PTY). Replacing the PTY with SDK-driven turns loses the official TUI, its slash commands, and the conservative subscription-use posture.
- The T3 Connect relay (Clerk + Cloudflare Worker + managed cloudflared tunnels): a hosted service, not a library. Tailscale/SSH cover Qursor's VPS case.
- Over-scoping: workflows, peer links, cross-machine thread moves, guest shares, PR watch reactors, load balancing. Each is large and orthogonal to "sessions survive the desktop closing".
- Any T3 naming, iconography, or "T3-compatible" framing (TRADEMARK.md).

## 15. Terminal-first + provider-aware: concrete coexistence statement

They can coexist, and T3's own code shows the seam exists: `claudeTranscriptHasUnseenMessages` handles a terminal `claude --resume` writing to the same session T3 drives. The workable model for Qursor:

1. **The PTY stays the primary, authoritative surface** for every agent session in qursor-core (on the desktop or the VPS). The user always sees and can type into the real CLI.
2. **A structured side channel per session carries only approvals and status**, not the transcript. Sources, in order of preference:
   - Claude Code **hooks** (`PreToolUse`, `Notification`, `Stop`, ...) or a permission MCP tool, configured by Qursor for the PTY-launched `claude`, posting to a local socket in qursor-core. This keeps the interactive TUI and the user's subscription login untouched.
   - Codex: `codex app-server` only if a session is run headless; for a TUI session, read status from its session files/notify hook.
   - OpenCode: its local HTTP server events alongside the TUI.
3. qursor-core turns those into `RuntimeRequest`-shaped records (T3's schema, in Rust/serde), persists them (SQLite, append-only with a sequence), and pushes them over its existing client protocol with `afterSequence` resume. A phone or second desktop can then **approve** without attaching to the PTY; the answer goes back through the same hook/socket, and the PTY simply proceeds. If the hook channel is unavailable, approval falls back to typing into the PTY — `responseCapability` captures which path is live.
4. Never auto-answer to emulate a mode, never let the structured channel and the PTY both answer the same request (first answer wins; the other is marked `resolved`), and on core restart mark pending requests `expired` exactly as T3 does.
5. Optional later: a fully structured "headless run" mode (Codex app-server / Claude stream-json) for unattended tasks, implemented in Rust against upstream protocol types, sharing the same `RuntimeRequest` and event schema — so the UI has one approval model regardless of how the agent was launched.

Net: borrow T3's **schemas, invariants and auth model**; keep Qursor's Rust core and PTYs; add a thin structured approvals/status channel rather than a second runtime.

## Not verified
- GitHub release list, stars and full commit history (shallow clone, GitHub API blocked in this session).
- Exact Claude CLI stream-json/hook flags (T3 uses the SDK; flags named above should be checked against the installed CLI).
- No code was run.
