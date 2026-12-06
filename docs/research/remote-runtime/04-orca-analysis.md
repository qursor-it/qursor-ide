> **Sintesi (it).** Orca (MIT, Electron) ha già un runtime headless (`orcad`, Node) installato via SSH
> sul server, raggiunto con un tunnel SSH, con un daemon PTY separato e pairing cifrato. Ha telemetria
> (PostHog), quindi solo idee per Qursor. Rilevante per Continuum: driver di ambiente a ricette shell,
> port forwarding, browser verso il localhost remoto.
> Il resto del documento è il rapporto di analisi originale, in inglese.

# Orca (stablyai/orca): remote and persistent-runtime design analysis

Source: `stablyai__orca` at `5ff2ef163fd207ce64325c03e51e0e9b3e71455f` (2026-12-04). This was a read-only analysis. The source code is the primary evidence; the user docs in `docs/site/content/docs/*.mdx` show what Orca advertises. Paths are relative to the repo root.

## 0. Identity, license, maturity

- **What it is:** an Electron 45 + React "agent IDE". It runs many agent CLIs (Claude Code, Codex, OpenCode and roughly 30 others under `src/main/<agent>/`) in PTYs, one git worktree per workspace. It also has "Bots" (Slack/Linear/GitHub triggers), orchestration (a coordinator agent with worker agents), a native chat UI over agent CLIs (`src/main/acp`, `src/main/native-chat`), and a mobile companion.
- **Language split:**
  - Almost everything is TypeScript on Node or Electron: about 3.67M non-test lines under `src/`, the largest codebase in this survey.
  - Rust appears only in small native helpers: `native/orca-terminal-host` (PTY daemon, `portable-pty`), `native/orca-sidecar` (file watcher) and the computer-use helpers. That is 25 `.rs` files in total.
  - `bun` is used for tooling and for a "standalone Bun orcad" build variant.
- **License:** the root `LICENSE` is MIT (Copyright 2026 Lovecast Inc.). `cloud/README.md` says that `cloud/` is also covered by the root MIT license.
- **Non-public parts:**
  - Production Terraform, deploy workflows, runbooks and push-gateway operations live in the private `stablyai/orca-cloud` repository (`cloud/README.md` "Deployment configuration").
  - The hosted connector service that receives Slack/Linear/GitHub events is not in the repo. Only its wire contract is public (`cloud/packages/connector-contract`).
  - The relay code is open, but the relay instance users actually connect to is run by Orca.
- **Maturity:**
  - `package.json` version is 1.4.214, and PR numbers in commit subjects are around #57,2xx. The clone is shallow (50 commits, all from 2026-12-04), so a full history and shortlog are not available.
  - In those 50 commits there are at least 10 human authors plus `orca-remote-automation[bot]`.
  - Engineering discipline is heavy: dozens of lint baselines in `config/`, an `AGENTS.md` per subsystem, and fuzz and integration tests on the Rust hosts.
  - The code points to a large, fast-moving, VC-scale team; `src/main` alone has about 180 top-level modules.
- **Telemetry:** Orca ships telemetry (`posthog-node` in `package.json`, `src/main/telemetry`, and `*-telemetry.ts` files everywhere), and some removal decisions are driven by it (`src/main/ssh/legacy-relay/README.md`). That is incompatible with Qursor's no-telemetry rule, so we take the design ideas only.

## 1. Remote server architecture: is there a headless server?

Yes. It is called **orcad**, a Node.js process (TypeScript) that hosts the full Orca runtime with no window. Its key parts:

- **Entry point:** `src/main/orcad/main.ts`, which dispatches to `serve-startup/orcad-command-startup.ts#main`.
- **RPC server:**
  - `src/main/orcad/host-runtime/orcad-runtime-rpc.ts#createOrcadRuntimeRpcServer` builds `OrcaRuntimeRpcServer` (`src/main/runtime/rpc/server/runtime-rpc.ts`) with `enableWebSocket: true`, a pinned bind host, a network-source policy and an optional web-client root.
  - The same RPC server runs inside the desktop app. "Share this computer" turns a desktop into a server.
- **Runtime model:** `src/main/runtime/orca-runtime.ts` (`OrcaRuntimeService`) owns projects, worktrees, terminals, tabs, layout, agent sessions, automations and bots. The desktop UI and the mobile and web clients are all RPC clients of a runtime, either local or remote.
- **How to run it:**
  - `orca serve` / `orca-ide serve` (`src/cli/server/*`, docs `remote-servers.mdx`).
  - It defaults to orcad. `ORCA_SERVE_RUNTIME=electron` falls back to a windowless Electron, which on macOS is what lets paired clients auto-update it.
- **Server-only Linux tarball:** `orca-server-linux-{x64,arm64}.tar.gz`, about 60 MB, contains orcad, a pinned Node runtime and the CLI. It needs no GTK/X11 and requires glibc 2.28 or newer.
- **Service install:** `orca serve service install` writes a systemd user unit or a launchd agent and warns when `loginctl enable-linger` is off (`src/cli/server/serve-service.ts`, `serve-service-format.ts`). It is not available on Windows.
- **Identity for cloned images:** `ORCA_INSTANCE_ID` or `orca serve reset-identity` regenerates the pairing key and paired devices (`src/cli/server/serve-reset-identity.ts`). This is a detail many projects miss.
- **Process supervision is very elaborate:** activation transactions, fences, rollback and crash-loop brakes (`src/main/managed-server/activation/*`, `lifecycle/*`). Most of that complexity comes from updating a live server without killing terminals.

### `cloud/` directory

This is not an agent host. It holds the mobile relay plus the push and connector infrastructure, all in TypeScript:

- `apps/relay`: Hono + `ws` + Postgres (SQLite for tests). One image runs as either a director or a cell, selected by `ORCA_RELAY_ROLE`.
- `apps/relay-edge`, `apps/connector-wake`: Cloudflare Workers (`wrangler.jsonc`).
- `apps/push`: an APNs/FCM gateway. The host authenticates with its X25519 key through an encrypted challenge.
- `apps/relay-fence-broker`, `apps/relay-ingress`: operations plumbing.
- `packages/relay-contract`: the splice state machine (`splice-state-machine.ts#SPLICE_STATE`) and the host proof (`host-proof-transcript.ts`, Curve25519-XSalsa20-Poly1305 challenge plus HMAC-SHA-256 proof).

## 2. Terminal lifecycle: PTY host process and persistence

- **Terminal daemon:** an out-of-process terminal daemon, `src/main/daemon/` (Node, `node-pty`). The entry is `daemon-entry.ts`, the server is `server/daemon-main.ts` / `daemon-server.ts`, and `AGENTS.md` describes it.
  - **Transport:** a Unix socket with mode 0600 or a Windows named pipe. A token file supplies authentication (`socketPath`/`tokenPath` arguments in `daemon-entry.ts`).
  - **Socket ownership:** the publish-by-`link`/`rename` endpoint ownership protocol is in `endpoint/publication/daemon-endpoint-ownership.ts`. `AGENTS.md` records seven review rounds and 23 defects before it settled. **Lesson:** never let a departing daemon `unlink` the canonical socket.
  - **Survival:** PTYs survive app quit, reload and upgrade. The app reattaches over the socket.
  - **Scrollback:** a headless emulator per session (`@xterm/headless`) produces snapshots on reattach. A durable on-disk history (`history/storage/*`, `history/restoration/*`, LZ4 checkpoints) provides **cold restore** of scrollback after the daemon or host dies; the process itself is gone.
  - **Linux isolation:** each terminal runs in its own `systemd-run --user --scope` (`process-scopes/terminal-scopes-runtime.ts`, `daemon-cgroup-scope.ts`). Optional caps come from `ORCA_TERMINAL_MEMORY_MAX` and `ORCA_TERMINAL_MEMORY_SWAP_MAX`.
- **Rust alternative:** `native/orca-terminal-host` (Rust, `portable-pty`, a built-in VT emulator in `src/emulator.rs`, `binary-v1` framing).
  - It supports **live PTY handover via `SCM_RIGHTS`** (`src/handover.rs`), Node to Rust or Rust to Rust, so shells keep their PIDs across daemon upgrades.
  - Rollout: it is opt-in (`ORCA_USE_RUST_DAEMON=1`) for the desktop and Node servers, and the default only for the "standalone Bun orcad" (README). **Status:** real code but still in rollout.
  - Packaging: launched through launchd on macOS and `systemd-run --user --scope` on Linux AppImage.
- **Relay host for structured providers:** a separate lazy "relay host" process carries chat-turn and tool-front durability (`src/main/daemon/daemon-relay-entry.ts`, `src/main/provider-relay/*`). It spawns only when a chat turn needs it.
- **Server-side behaviour (orcad):** the same daemon runs on the server, so terminals outlive both the client and orcad restarts. The docs note that the daemon "keeps running when `orca serve` restarts".

## 3. SSH

- **Libraries:**
  - `ssh2` (`src/main/ssh/connection/ssh-connection.ts#SshConnection`, imports from `'ssh2'`).
  - System OpenSSH as a second transport (`src/main/ssh/system-transport/*`, `ssh-transport-selection.ts`), used for GSSAPI/Kerberos, FIDO2 `-sk` keys, ProxyCommand and similar cases.
  - ControlMaster multiplexing is on by default (`ssh-control-socket.ts`).
  - `~/.ssh/config` import with `ssh -G` deduplication; host keys are checked against `known_hosts` (`ssh/host-keys`).
- **It installs software on the remote.** The current design (1.4.225+, per `ssh/legacy-relay/README.md`) deploys **orcad itself** to the SSH host:
  1. `managed-server/install/orcad-remote-deploy.ts`, `orcad-remote-install.ts#installOrcadBundle` and `remote-versioned-install.ts` install into `~/.orca-remote` (`remote-install-root.ts#RELAY_REMOTE_DIR`) as versioned slots with install locks and garbage collection.
  2. A **pinned Node runtime** is fetched (`orcad-remote-node-runtime.ts`). Either the host downloads it from nodejs.org or a mirror, or the desktop uploads it (`remote-node-runtime-host-download.ts`); the hash is checked against `shared/node-runtime/node-runtime-pin.ts` either way.
  3. orcad starts detached and **bound to loopback** (`orcad-remote-launch.ts`). Readiness is published to a file.
  4. The desktop opens an **SSH local forward** to it (`lifecycle/orcad-managed-tunnel*.ts`, `OrcadManagedTunnelManager`) and rewrites the pairing offer to `127.0.0.1:<localPort>` (`orcad-tunneled-pairing.ts#tunneledOrcadPairingCode`, which refuses any non-loopback endpoint).
  5. If sshd forbids forwarding, a **stdio bridge** applies: an inline Node script on the remote pipes stdin/stdout to the orcad port, with base64 mode for PowerShell (`lifecycle/orcad-stdio-bridge-script.ts`).
- **Native modules on the remote:** remote terminals need `node-pty` there. Linux hosts may need `build-essential` + `python3`; without them, files, git and the editor still work but terminals do not (`ssh.mdx`).
- **Earlier design:** a `relay.js --detached` process held the PTYs. A compatibility bridge keeps old terminals alive until they exit (`ssh/legacy-relay/`, due for removal after 2027-01-15).
- **Result:** "SSH target" and "Remote Orca Server" converge on the same thing, **orcad on the host, reached over an authenticated tunnel**. SSH is just a bootstrap and transport.
- **Reconnect:** "Keep terminals alive until reset" is on by default, or a 60 s to 7 day detach timeout. Reconnect on launch, scrollback replay and reattach are covered in `ssh.mdx` and `ssh/connection/reconnect/*`.

## 4. Pairing, auth and security boundaries

- **Pairing offer:**
  - Defined in `shared/remote-runtime/pairing/mobile-relay-pairing-offer.ts` (v2) and `pairing.ts#encodePairingOffer`.
  - The URL has the form `orca://pair?code=<base64url JSON>` and carries `{endpoint (ws/wss), deviceToken, publicKeyB64 (Curve25519, pinned), scope: mobile|runtime, relay?}`.
  - UI offers expire after 10 minutes (mobile) or 1 hour (runtime). Each device gets its own revocable grant (`orca pair devices|revoke`).
  - Only the server's local user can mint pairings (`orca pair`); paired clients cannot.
- **Transport encryption even on LAN or a tunnel:**
  - The paired E2EE handshake is `shared/remote-runtime/e2ee/paired-e2ee-client-handshake.ts` and `remote-runtime-client-handshake.ts#sendRemoteRuntimeTokenAuth`. The token is sealed in the handshake.
  - Keys: X25519 (tweetnacl `box.before`), then `derivePairedE2EEV2KeySchedule` (HKDF-SHA256 over the transcript and both nonces, producing per-direction keys and a session id), then NaCl `secretbox` frames (`mobile-e2ee-v2-framing.ts`).
  - This is roughly a Noise-like design built by hand, with the server key pinned in the offer.
- **Network exposure policy:**
  - `runtime/rpc/server/serve-network-source-policy.ts` accepts loopback, LAN, Tailscale (CGNAT 100.64/10) and same-prefix IPv6.
  - Public addresses are refused unless `--allow-public` is set or the pairing address is public. `--refuse-public` forces refusal.
  - `pinnedBindHost` stops pairing from widening a loopback bind.
  - The docs push **Tailscale** as the recommended path and say never to expose the port publicly.
- **Local daemon:** socket 0600 plus a token file.
- **Browser tunnel destination policy:** `browser/network/tunnels/browser-network-tunnel-destination-policy.ts` blocks link-local addresses (cloud metadata), Orca's own listeners, and non-loopback targets for port forwards.
- **No sandbox for agents.** Agents run as the server's user with that user's credentials. Per-terminal cgroups set memory limits only. The mobile docs say plainly: "Pairing is not ... a per-repository sandbox." The only isolation is recipe VMs (§7).
- **Credentials live on the server:** agent CLIs must be installed and signed in on the server; `orca account add --agent claude|codex` handles this headlessly. Bots need the server's own Orca Cloud sign-in (`orca auth login`, device-code flow).

## 5. Mobile access

- **App:** React Native/Expo in `mobile/`. Store builds exist for iOS and Android (`mobile.mdx`, beta).
- **Two paths to the session:**
  1. **Direct:** a WebSocket to the host's runtime RPC (port 6768) over LAN or Tailscale, with an E2EE handshake.
  2. **Orca Relay:** host and phone both open **outbound** WebSockets to a relay cell, and the relay splices frames (`cloud/packages/relay-contract/src/splice-state-machine.ts`).
     - Content is end-to-end encrypted with keys from pairing; the relay sees only ciphertext.
     - The host proves key ownership to the relay (`host-proof-transcript.ts`). The director assigns hosts to cells and migrates them (`docs/relay-region-correction/*`).
     - It requires an Orca Cloud sign-in. Relay v1 is mobile-only: `createPairingOfferSchema` rejects `relay` for `scope: 'runtime'`.
- **Push notifications:** the host signs to the push gateway and the gateway delivers through APNs/FCM (`cloud/apps/push`). Phones hold no gateway credential.
- **Phone UI:** the paired desktop can serve mobile web UI bundles checked against a hash manifest (`shared/mobile-web-bundle`). The docs flag that the desktop is in the phone's trust boundary.
- **Features:** terminal view and input, chat UI, source control, workspace creation and browser "Mobile" viewport. The phone is a remote control for the host, not a separate cloud agent.

## 6. Worktree and remote workspace management

- **Local worktrees:** `src/main/git/worktrees/creation/worktree-add.ts` (base-ref refresh and progress) and `src/main/workspaces/creation/*` (reserved paths, concurrency, exact-name).
- **Execution-host routing:** `workspaces/execution-host/repo-execution-host.ts` and `project-runtime-git-router.ts` choose local, WSL, SSH or a paired runtime per project or workspace ("Run on" picker).
- **Remote worktrees:** on a remote runtime they are just the server's local worktrees, created by orcad (`runtime/workspaces/creation/runtime-local-git-worktree-create.ts`).
- **Multiple clients:** the sidebar can hide workspaces created by other clients. The server owns the layout and tab state, and reconnect restores it without duplicated tabs (`remote-layout-snapshot`, `layout-owner`).

## 7. Provisioning: per-workspace "Cloud VM" recipes (experimental)

- **Driver seam:** `src/main/environment-providers/environment-provider-driver.ts#EnvironmentProviderDriver` defines `create/resume/suspend/destroy/status`, with capability flags (`memoryPause`, `maxSessionMs`, `fsPersistOnStop`, `idleStopMs`).
- **Only one driver exists:** `shell-recipe-driver.ts`. Recipes are user scripts declared in `orca.yaml` (`environmentRecipes`). A script prints a JSON result (`shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipes.ts`) containing either `{type:'orca-server', pairingCode, projectRoot}` or `{type:'ssh', ...}`.
- **Lifecycle:** `src/main/ephemeral-vm/*` handles suspend, resume, wake pairings, lost contact and cleanup.
- **BYO cloud only:** "Orca does not sell managed VPS hosting" (`ways-to-run.mdx`). Vercel Sandbox, Fly, Modal and Docker are reached through user-written scripts, often written by an agent skill (`orca-per-workspace-env`). Orca has no native provider integrations.
- **Status:** experimental (Settings → Experimental). The seam is real; provider breadth is advertised but only works through scripts.

## 8. Port forwarding and browser preview

- **SSH forwards:** `ssh/port-forwarding/*`, with an ssh2 provider and a system-ssh provider. Privileged ports are remapped (80 → 10080). Forwards persist across restarts and reconnects. Listening ports are detected from `/proc/net/tcp` on the remote (`ports/linux-proc-net-listeners.ts`).
- **Paired-runtime forwards:** `ports/paired-forwards/*` tunnel through the runtime connection, with no SSH needed, using a multiplexed stream tunnel (`browser/network/tunnels/*`).
- **Browser preview:** Electron browser panes (`src/main/browser/*`, CDP, sessions, cookies).
  - For remote workspaces, pane traffic goes through the runtime tunnel ("execution routes"), so `localhost:3000` reaches the remote's loopback.
  - A headless Linux server can host browser panes on its own Xvfb (`remote-servers.mdx` GPU section). The server-only tarball has no browser panes.
- **Agent browser:** `src/main/browser/agent-browser` is separate tooling for agents.

## 9. Remote file access

- **Paired runtime:** RPC file methods (`src/main/runtime/files/*`: `file-access.ts`, `file-mutations.ts`) plus a watcher, either the Rust `orca-sidecar` or the Node fallback.
- **SSH targets:** SFTP when available, otherwise system-OpenSSH-only transfer with no folder download (`ssh/filesystem`, `ssh/file-transfer`). "Open in VS Code/Cursor/Zed Remote-SSH" is supported for SSH targets only.

## 10. Agent lifecycle

- **Launch:** `src/main/agent-launch/*` handles launch modes, prompt delivery and pane attachment.
- **Status:** two channels into one hook server (`src/main/agent-hooks/README.md`):
  1. Managed per-agent hooks and plugins that POST to a loopback hook server.
  2. **OSC 7501 "Program Status Protocol"** parsed from PTY output.
  - Hooks take precedence over OSC 7501. Status propagates over SSH and remote runtimes.
- **Chat view:** native chat and ACP (`src/main/acp`, `native-chat`) give a structured view over the same CLI sessions, convertible to and from the terminal.
- **Durability:** agents are PTY children of the daemon, so they share terminal durability. "Losing contact with a host is not evidence that its work stopped" (`ssh.mdx`), and Orca never assumes a remote agent died.

## 11. Real vs advertised vs planned

| Feature | Status (from code) |
|---|---|
| orcad headless server, `orca serve`, server-only tarball, systemd/launchd service | Real; docs say **Beta** |
| SSH host bootstrap deploying orcad + pinned Node + tunnel/stdio bridge | Real (newest path; legacy relay bridge for old sessions) |
| Out-of-process PTY daemon, survives app restart, cold scrollback restore | Real (Node default) |
| Rust PTY host with SCM_RIGHTS live handover | Real code, opt-in rollout |
| E2EE pairing (X25519 + HKDF + secretbox), per-device revocable tokens | Real |
| Mobile app via LAN/Tailscale or Orca Relay | Real, beta; relay is hosted by Orca (code open, ops private) |
| Cloud VM per-workspace recipes | Experimental; only a shell-script driver |
| Bots via Slack/Linear/GitHub | Depends on the closed hosted connector service |
| "Orca-hosted VPS" | Explicitly **not** offered |
| Agent sandboxing | Not present (cgroup memory caps only) |

## 12. Relevance to Qursor Continuum and the MVP

MVP goal: run the core on a VPS and reconnect from the desktop app.

**Directly relevant (adopt the idea):**

1. **One runtime, many clients.** Orca's key move is that the desktop app is *also* a client of a runtime RPC. Local and remote are the same protocol, and "Share this computer" is a flag. Qursor already has `crates/qursor-core` as a headless terminal owner (ADR-0127). The Continuum MVP is the same move: expose core's protocol over an authenticated network transport and let the Tauri app attach to a local or a remote core.
2. **SSH as bootstrap, not as data plane.** Deploy the core binary over SSH to `~/.<app>-remote/<version>/`, start it detached and **bound to loopback**, then reach it through an SSH local forward. Fall back to a stdio bridge when forwarding is disabled. Qursor has an advantage here: a static Rust binary needs no pinned Node download and no `node-pty` compile on the host. Orca's troubles with build tools and Node mirrors simply disappear.
3. **Pairing model.** A short-lived offer (endpoint + one-time token + pinned server public key); per-device long-lived tokens, listed and revocable from the server's local shell; only the local user can mint pairings. Copy this. In Rust, prefer an established Noise implementation (`snow`, Noise_XX/IK) or TLS with a pinned self-signed cert over a hand-rolled NaCl handshake.
4. **Network posture.** Bind to loopback by default, refuse public addresses unless explicitly allowed, and keep a pinned bind host so pairing cannot widen exposure. Document Tailscale/SSH tunnels as the path. This is cheap and right.
5. **Terminal durability.** PTYs live in a daemon that outlives the UI; a per-session headless VT emulator gives reattach snapshots; on-disk scrollback history gives cold restore. Qursor core should keep the emulator state (e.g. `alacritty_terminal`/`vt100` crate) so reconnect does not depend on replaying raw bytes. The socket-ownership traps in `src/main/daemon/AGENTS.md` (`link`+`rename`, never unlink on shutdown) are worth reading before writing qursor-core's endpoint code.
6. **Lingering and service install.** `serve service install` writes a systemd user unit and warns about `loginctl enable-linger`. Per-terminal `systemd-run --user --scope` adds cgroup memory caps. This is the right shape for a VPS daemon, and it also solves kill-on-quit semantics on the server side.
7. **Clone-safe identity:** `ORCA_INSTANCE_ID` / `reset-identity` for VM images.
8. **"Unreachable ≠ dead".** Detached-session retention policy (keep until reset, or 60 s to 7 days) and never presuming a remote agent died. This fits Qursor's "human decides" principle.
9. **Credentials stay on the server.** Agent CLIs are signed in on the VPS (`orca account add` headless). Continuum should make the same explicit statement, with no credential forwarding in the MVP.

**Relevant later (Continuum phase 2+):**

- The port-forward manager with `/proc/net/tcp` detection and persistent forwards, plus browser-pane traffic tunnelled through the runtime connection, for remote dev-server preview.
- The `EnvironmentProviderDriver` interface (create/resume/suspend/destroy/status plus capability flags), with a shell-recipe driver whose JSON output says "pair with this" or "ssh here". It is a cheap, provider-agnostic way to get per-workspace VMs without integrating any cloud SDK.
- The OSC 7501 program-status channel as a hook-free fallback for agent state over remote PTYs.
- Rust PTY handover via `SCM_RIGHTS` for zero-downtime core upgrades on a VPS. This is an advanced item; the MVP can require "no live terminals" before an upgrade, as Orca's managed-server gate does.

**Not relevant / avoid:**

- **The Orca Relay + push gateway + director/cell infrastructure** (`cloud/`). This is hosted, ops-heavy (Postgres, Cloudflare Workers, Terraform in a private repo) and needs an account. For the MVP, Tailscale/SSH covers reachability. Revisit only if mobile is a goal, and then prefer outbound-only E2EE splice (their design) over exposing ports.
- **Mobile app, Bots, the connector service, telemetry-driven rollouts.** These are out of scope, and telemetry is forbidden by Qursor's rules.
- **Electron fallback runtime, Node runtime pinning and mirrors, remote `node-pty` compilation, the legacy relay bridge.** All are artifacts of a Node stack.
- **The activation/fence/rollback transaction machinery** in `managed-server/activation`. It reflects Orca's scale and its history of live-upgrade bugs; a versioned-slot install with "refuse upgrade while terminals live" is enough for the MVP.
- **Multi-client layout ownership and teammate views.** Useful only once several people share a core.

**Main takeaway:** Orca already ships the design Continuum is aiming for: a headless runtime on any host, SSH used only to deploy the runtime and tunnel to it, E2EE pairing with per-device revocation, and PTYs that outlive every client. Its main costs come from Node. Qursor's Rust core lets it reproduce the core of this (deploy one binary, bind to loopback, SSH tunnel, pair, reattach) with much less code.
