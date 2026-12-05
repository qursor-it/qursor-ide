> **Sintesi (it).** Evidenze su termini dei provider, login headless, licenze e sicurezza, con citazioni
> e URL (accesso 2026-12-04). Le pagine OpenAI e xAI non erano raggiungibili: quei punti sono marcati
> [secondary]. Non è un parere legale. Le conclusioni usate dalla decisione sono in `11-security-model.md`.
> Il resto del documento è il rapporto originale, in inglese.

# 06 — Provider terms, headless login, licenses and security for a Qursor VPS runtime

All sources accessed **2026-12-04** unless noted. Not legal advice. Where a host could not be
reached from this research sandbox (openai.com, developers.openai.com, learn.chatgpt.com,
help.openai.com, x.ai, theregister.com, thenewstack.io) the claim rests on search-engine
snippets or secondary reporting and is marked **[secondary]**. Re-check those pages before
shipping anything that depends on them.

Scenario assumed throughout: one person, on a Linux VPS they control, runs the **official,
unmodified** agent CLIs (Claude Code, Codex CLI, Gemini CLI, OpenCode, maybe Grok Build) in PTYs
owned by `qursor-core`, signed in with **their own** accounts, kept alive while the desktop app is
closed, sometimes started by a schedule with nobody watching.

---

## 0. Verdicts at a glance

| | Remote VPS | Unattended / scheduled | Many concurrent sessions | Sharing an account between people | Official CLI under a third-party orchestrator |
|---|---|---|---|---|---|
| **Claude Code + Pro/Max/Ultra** | Allowed (documented) | Allowed for the official CLI (`setup-token` is documented "for CI pipelines, scripts"); limits "assume ordinary, individual usage" | Not forbidden; one pool of plan limits; heavy 24/7 fan-out is a grey zone | **Forbidden** | Allowed if the binary is unmodified and the user signs in through Anthropic's own flow; the orchestrator must **not collect, store or intermediate** the Claude.ai credential |
| **Claude Agent SDK** | n/a | n/a | n/a | n/a | Third-party products must use **API keys**, not claude.ai login (Commercial Terms) |
| **Codex CLI + ChatGPT plan** | Allowed (`codex login --device-auth`) | Documented for "trusted" CI runners as an *advanced* path; API key recommended for automation | Not forbidden; **do not share one `auth.json` across concurrent jobs or machines** (refresh-token race) | **Forbidden** | Allowed; OpenAI now runs a "Sign in with ChatGPT" programme for third-party apps [secondary] |
| **Gemini CLI + Google account** | Allowed; headless needs a cached login (`NO_BROWSER=true`) or an API key | Unclear for Google-account login; API key / Vertex is the documented headless path | Per-user daily quotas; nothing found against it | Not verified for Google; assume forbidden | Running the official `gemini` binary is fine; **using Gemini CLI's OAuth from other software is explicitly a violation** |
| **OpenCode** | Allowed (MIT, BYO provider) | Per provider | Per provider | Per provider | Claude Pro/Max via OAuth plugin: **Anthropic prohibits it**, OpenCode removed it in 1.3.0. New "Claude Agent" provider that drives the official `claude` binary: **unclear** |
| **xAI Grok Build CLI** | Unknown | Unknown | Unknown | Unknown | Exists as a beta ("Grok Build", May 2026); terms **not verified** |

Bottom line for Qursor: the VPS runtime is fine **if** Qursor is a process supervisor for the
official CLIs, each user logs in inside the CLI's own flow, and Qursor never reads, copies,
stores, proxies or injects provider subscription tokens. That matches the existing rule in
`AGENTS.md` ("No Claude OAuth helper"). Multi-user/company mode must be one provider account per
human (or API keys / Team / Enterprise), never one shared subscription.

---

## 1. Provider terms

### 1.1 Anthropic — Claude Code with Pro / Max / Ultra

**Sources**
- Claude Code docs, *Legal and compliance* — https://code.claude.com/docs/en/legal-and-compliance
- Claude Code docs, *Authentication* — https://code.claude.com/docs/en/authentication
- Anthropic *Consumer Terms of Service* (effective Oct 8, 2025) — https://www.anthropic.com/legal/consumer-terms
- Claude Code docs, *Agent SDK overview* — https://code.claude.com/docs/en/agent-sdk/overview
- Claude Help Center article 15036540 (dated Oct 30, 2026 on the page) — https://support.claude.com/en/articles/15036540

**Key quotes**

- Which terms apply: "Consumer Terms of Service - for Free, Pro, Max, and Ultra users"; Commercial
  Terms "for Team, Enterprise, and Claude API users". (legal-and-compliance)
- Usage limits: "Advertised usage limits for Pro, Max, and Ultra plans assume ordinary, individual
  usage of Claude Code and the Agent SDK." (legal-and-compliance)
- OAuth scope: "OAuth authentication is intended exclusively for purchasers of Claude Free, Pro,
  Max, Ultra, Team, and Enterprise subscription plans and is designed to support ordinary use of
  Claude Code and other native Anthropic applications."
- Third-party developers: "Anthropic does not permit third-party developers to offer Claude.ai
  login into their own applications, or to route requests through Free, Pro, Max, or Ultra plan
  credentials on behalf of their users. Moreover, developers may not collect, store, or
  intermediate Claude.ai credentials or session tokens — sign-in to a Claude account must complete
  through Anthropic's own flow."
- The carve-out that matters for Qursor: "Nor does it prevent an end user from signing in to the
  unmodified Claude Code binary with their own Claude subscription, including where a platform
  hosts Claude Code as described under *Can customers offer Claude Code in their products?*"
- Hosting Claude Code in a product: "preinstalling or running Claude Code in your products or
  services (e.g. in hosted sandboxes or other agent infrastructure) requires agreeing to our
  Commercial Terms of Service" and "The Claude Code binary must not be modified … customers may not
  remove, disable, or restrict any authentication method built into it" and "Customers may not pay
  for, resell, or intermediate Claude usage on their end users' behalf. Each end user must
  authenticate with their own Anthropic API key, Claude subscription plan credentials, or 3P
  inference provider credential".
- Enforcement: "Anthropic reserves the right to take measures to enforce these restrictions and may
  do so without prior notice."
- Consumer Terms §2: "You may not share your Account login information, Anthropic API key, or
  Account credentials with anyone else. You also may not make your Account available to anyone
  else."
- Consumer Terms §3(7): prohibited — "Except when you are accessing our Services via an Anthropic
  API Key or where we otherwise explicitly permit it, to access the Services through automated or
  non-human means, whether through a bot, script, or otherwise."
- Explicit permission for scripted use of the official CLI (Authentication docs): "For CI
  pipelines, scripts, or other environments where interactive browser login isn't available,
  generate a one-year OAuth token with `claude setup-token`" … "This token authenticates with your
  Claude subscription". The docs also discuss unattended use: "Renewing early matters most for
  sessions that run unattended."
- Agent SDK: "Unless previously approved, Anthropic does not allow third party developers to offer
  claude.ai login or rate limits for their products, including agents built on the Claude Agent
  SDK. Use the API key authentication methods" and "Use of the Claude Agent SDK is governed by
  Anthropic's Commercial Terms of Service, including when you use it to power products and services
  that you make available to your own customers". (agent-sdk/overview)
- Billing of SDK / `claude -p` (support 15036540): June 15, 2026 — "We've paused the
  previously-announced changes to Claude Agent SDK usage"; Agent SDK, `claude -p` and "third-party
  app usage still draw from your subscription limits". Oct 7, 2026 — "Claude Max, Ultra, and Team
  plans now include monthly API credits", usable for the Agent SDK and `claude -p` with an API key
  from a linked Console organization.

**Timeline of the 2026 third-party restriction** [secondary; Anthropic's own pages above are the
authority]: Jan 9, 2026 server-side checks blocked third-party tools (OpenCode, Cline, RooCode,
OpenClaw) from using Pro/Max OAuth; Feb 19–20, 2026 docs updated to say subscription OAuth in
third-party tools violates the terms
(https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access,
https://winbuzzer.com/2026/02/19/anthropic-bans-claude-subscription-oauth-in-third-party-apps-xcxwbn/);
Mar 19, 2026 legal demand to OpenCode, which removed Anthropic OAuth; Apr 4, 2026 third-party
harnesses moved to "extra usage" billing
(https://venturebeat.com/technology/anthropic-cracks-down-on-unauthorized-claude-usage-by-third-party-harnesses);
a June 15 SDK-credit plan was paused (support article above). The **current** official text is
the legal-and-compliance page quoted above.

**Classification for Qursor**

| Use | Status |
|---|---|
| Run unmodified `claude` on your own VPS, logged in with your own Pro/Max/Ultra | **Explicitly allowed** (carve-out + auth docs cover SSH/headless) |
| Scheduled / unattended runs of the official CLI with your own subscription | **Allowed in principle** (setup-token "for CI pipelines, scripts"; unattended sessions discussed) but bounded by "ordinary, individual usage" — high-volume 24/7 automation is a **grey zone**; API key is the safe choice for heavy automation |
| Several concurrent `claude` sessions for one person | **Not forbidden**; all draw the same plan limits; "ordinary, individual" applies — **unclear** at large scale |
| Two or more people using one subscription (incl. a "company VPS" on one Max login) | **Explicitly forbidden** |
| Qursor capturing `/login` output, reading `~/.claude/.credentials.json`, storing `CLAUDE_CODE_OAUTH_TOKEN` in Qursor's vault and injecting it | **Forbidden or very close to it** ("collect, store, or intermediate … session tokens"). The user should paste/keep the token in their own environment, or log in inside the PTY. |
| Qursor built on the Agent SDK offering claude.ai login to users | **Forbidden** without approval; use API keys |
| Qursor (or a company) hosting Claude Code for others | Needs **Commercial Terms**; each end user brings their own credential; no resale |

### 1.2 OpenAI — Codex CLI with ChatGPT Plus / Pro / Business

**Sources** (OpenAI hosts were unreachable from this sandbox — all **[secondary]** except the code)
- Codex auth docs — https://developers.openai.com/codex/auth
- "Maintain Codex account auth in CI/CD (advanced)" — https://developers.openai.com/codex/auth/ci-cd-auth
- Non-interactive mode — https://developers.openai.com/codex/noninteractive
- OpenAI Terms of Use — https://openai.com/policies/row-terms-of-use/ ; Business Terms — https://openai.com/policies/business-terms
- "Using Codex with your ChatGPT plan" — https://help.openai.com/en/articles/11369540-codex
- Codex source, `openai/codex` @ main (commit dated 2026-12-04): `codex-rs/cli/src/main.rs`,
  `codex-rs/cli/src/login.rs`, `codex-rs/config/src/types.rs`, `codex-rs/login/src/auth/manager.rs`

**Key quotes / facts**
- CLI itself, on a remote box: "On a remote or headless machine? Use `codex login --device-auth`
  instead." (login.rs, verified locally)
- CI guide [secondary]: "Use one auth.json per runner or per serialized workflow stream. Do not
  share the same file across concurrent jobs or multiple machines." and "the supported CI/CD
  strategy is not 'call the refresh API yourself.' It is 'run Codex and persist the updated
  auth.json.'" It targets *trusted* runners; the JA page says not to use it on public/OSS repos.
- Auth docs [secondary]: `auth.json` "contains access tokens. Don't commit it, paste it into
  tickets, or share it in chat."
- Terms [secondary]: users "may not share your account credentials or make your account available
  to anyone else"; consumer terms prohibit "automatically or programmatically extract data or
  Output" (aimed at scraping ChatGPT, not at running the official Codex CLI).
- Third-party apps [secondary]: OpenAI announced "Sign in with ChatGPT" for third-party apps at
  DevDay (Sep 29, 2026), with OpenCode among partners; usage draws from the plan's Codex limits,
  with per-app weekly caps (https://flaviocopes.com/sign-in-with-chatgpt/,
  https://thenewstack.io/sign-in-with-chatgpt/).

**Classification**: VPS **allowed** (device auth exists for exactly this). Unattended runs:
**documented as advanced** for trusted runners; API key (`CODEX_API_KEY`, `codex exec`) is the
recommended automation path. Concurrent sessions: **not forbidden**, but a shared `auth.json`
across machines/concurrent refreshers is **explicitly discouraged** (single-use refresh tokens).
Account sharing: **forbidden**. Under an orchestrator: **allowed** (and OpenAI is actively
opening subscription use to third-party apps).

### 1.3 Google — Gemini CLI

**Sources** (from `google-gemini/gemini-cli` @ main, 2026-12-04)
- `docs/resources/tos-privacy.md` — https://github.com/google-gemini/gemini-cli/blob/main/docs/resources/tos-privacy.md
- `docs/get-started/authentication.mdx`, `docs/resources/quota-and-pricing.md`
- Gemini Code Assist terms — https://developers.google.com/gemini-code-assist/resources/privacy-notices ; Google ToS — https://policies.google.com/terms

**Key quotes**
- "Directly accessing the services powering Gemini CLI (for example, the Gemini Code Assist
  service) using third-party software, tools, or services (for example, using OpenClaw with Gemini
  CLI OAuth) is a violation of applicable terms and policies. Such actions may be grounds for
  suspension or termination of your account."
- Headless: "Headless mode will use your existing authentication method, if an existing
  authentication credential is cached. If you have not already signed in … you must configure
  authentication using environment variables: Use Gemini API Key / Vertex AI".
- Sign-in with Google "requires a web browser on a machine that can communicate with the terminal".
- Quotas (per user per day): Code Assist individual 1,000; Google AI Pro 1,500; Ultra 2,000; API
  free tier 250.

**Classification**: Running the **official `gemini` binary** under Qursor is fine; reusing its OAuth
token from anything else is **explicitly forbidden**. VPS: **allowed**, with `NO_BROWSER=true`
manual flow or API key. Unattended with a personal Google account: **unclear** (nothing found
either way; API key / Vertex is the documented headless path). Sharing: not verified for Code
Assist individuals — treat as forbidden (Google accounts are personal).

### 1.4 OpenCode

**Sources** (`anomalyco/opencode` @ main, 2026-12-04; MIT)
- `services/site/src/docs/v1/content/providers.mdx` (Anthropic section)
- `services/site/src/docs/content/claude-agent.mdx` (front-matter `noindex: true`, i.e. not yet
  linked publicly)

**Key quotes**
- "There are plugins that allow you to use your Claude Pro/Max models with OpenCode. Anthropic
  explicitly prohibits this. Previous versions of OpenCode came bundled with these plugins but that
  is no longer the case as of 1.3.0. … you can use the following subscriptions in OpenCode with zero
  setup: ChatGPT Plus, Github Copilot, Gitlab Duo".
- New "Claude Agent" provider: "Use your Claude plan or another Claude Code login. Claude Agent runs
  Claude Code on your machine" … "Claude uses OpenCode's tools and permissions instead of Claude
  Code's built-in tools. Your Claude Code settings, CLAUDE.md files, hooks … are not loaded."
- Credentials: `~/.local/share/opencode/auth.json`.

**Classification**: OpenCode + API keys: governed by each provider, **allowed**. OpenCode + ChatGPT
plan: **allowed** (OpenAI partner [secondary]). OpenCode + Claude subscription via OAuth plugin:
**forbidden**. OpenCode "Claude Agent" (drives the official binary but swaps its tools and prompt,
i.e. uses Claude Code as a model backend for another harness): **unclear** — it sits between
Anthropic's "unmodified binary with own subscription" carve-out and the April 2026 "third-party
harness → extra usage" policy. Qursor should not market or default to this path.

### 1.5 xAI — Grok

[secondary, x.ai unreachable] xAI's coding CLI is **"Grok Build"**, early beta announced
~May 14, 2026 (https://x.ai/news/grok-build-cli, https://gigazine.net/gsc_news/en/20260515-grok-build-beta/,
https://www.eweek.com/news/xai-grok-build-coding-agent/), initially for SuperGrok Heavy; reports
conflict on whether it needs a subscription or an xAI API key; it reportedly has a headless mode.
Its terms on remote/automated/shared/wrapped use were **not verified**. Treat as unsupported in the
VPS MVP until someone reads x.ai/cli and xAI's consumer/API terms. (Older community "grok-cli"
projects are not xAI's.)

---

## 2. Headless login on a VPS and where credentials live

| CLI | Headless login | Non-interactive credential | Stored at (Linux) | Notes |
|---|---|---|---|---|
| Claude Code | `claude` / `claude auth login`: prints URL; "If your browser shows a login code … paste it into the terminal" — works over SSH | `CLAUDE_CODE_OAUTH_TOKEN` from `claude setup-token` (1-year, subscription; not saved anywhere by the CLI; no Remote Control / claude.ai connectors); `ANTHROPIC_API_KEY`; `apiKeyHelper` | `~/.claude/.credentials.json`, mode 0600 (or `$CLAUDE_CONFIG_DIR/.credentials.json`) | Precedence: cloud provider > `ANTHROPIC_AUTH_TOKEN` > `ANTHROPIC_API_KEY` > `apiKeyHelper` > `CLAUDE_CODE_OAUTH_TOKEN` > profiles > `/login`. `--bare` ignores `CLAUDE_CODE_OAUTH_TOKEN`. `claude auth status --text` shows "Sign-in ends". Login is not extended by use. |
| Codex CLI | `codex login --device-auth` (falls back to browser flow if device code not enabled for the account) | `printenv OPENAI_API_KEY \| codex login --with-api-key`; `CODEX_API_KEY` (codex exec); `CODEX_ACCESS_TOKEN` / `--with-access-token` (workspace tokens) | `$CODEX_HOME/auth.json` (`~/.codex/auth.json`) by default | `cli_auth_credentials_store = file \| keyring \| auto \| ephemeral` (types.rs). Refresh rewrites `auth.json`: must be writable, one per host. |
| Gemini CLI | "Sign in with Google" + `NO_BROWSER=true` for the manual code flow | `GEMINI_API_KEY`; Vertex (`GOOGLE_CLOUD_PROJECT` + ADC / `GOOGLE_API_KEY`); `.gemini/.env` | `~/.gemini/oauth_creds.json`; keychain via `keychainService`, file fallback `gemini-credentials.json`, forced by `GEMINI_FORCE_FILE_STORAGE=true` | Workspace / Code Assist licences need `GOOGLE_CLOUD_PROJECT`. |
| OpenCode | `/connect` (ChatGPT has a "headless" option) or `opencode auth login` | Provider API keys | `~/.local/share/opencode/auth.json`; MCP tokens `mcp-auth.json` | Inherits each provider's rules. |
| Grok Build | not verified | reportedly `XAI_API_KEY` [secondary] | not verified | — |

**Containers / sandboxes**
- No keyring daemon in a container or a bare VPS: Codex `auto` and Gemini fall back to files;
  Claude always uses a file on Linux. Persist `~/.claude`, `~/.codex`, `~/.gemini`,
  `~/.local/share/opencode` on a volume, writable (token refresh writes back), mode 0700/0600, owned
  by the agent user. Rebuilding a container without the volume logs you out.
- Never bake credential files or env tokens into an image, a git repo or Qursor's DB.
- Do not copy one `auth.json`/`.credentials.json` to several hosts or containers that run at the
  same time (Codex refresh tokens are single-use; Anthropic says sign-in must go through its flow).
  One login per host per CLI.
- A container is **not** a secret boundary against the agent inside it. Paseo SECURITY.md: "In
  Docker … Mounted workspaces and credentials are still fully available to anything the agents run
  inside the container." The agent needs its own provider credential to work, so it can always read
  it; isolation only protects *other* secrets (Qursor's vault, SSH keys, other users).
- `CLAUDE_CONFIG_DIR` / `CODEX_HOME` let one Linux user keep separate profiles, but they are not
  a security boundary between them either.

---

## 3. Licenses

### 3.1 What each project is

| Project | License (verified locally) | Notes |
|---|---|---|
| **Qursor IDE** | **MIT** — `LICENSE` ("Copyright (c) 2026 Titouan BENOIT and contributors / Copyright (c) 2026 Qursor"), root `package.json` `"license": "MIT"` | **No `license` field in any `Cargo.toml`** (root, `crates/*`, `apps/desktop/src-tauri`) — add `license = "MIT"` to `[workspace.package]`. No NOTICE / third-party notices file in the repo. |
| **herdr-core** | **Apache-2.0** (`Cargo.toml license = "Apache-2.0"`, workspace-inherited) | Links **libghostty-vt** (MIT, git submodule `vendor/ghostty`) plus simdutf, highway, wuffs, Zig compiler_rt, uucode, musl, Rust std. Ships aggregated notices from `distribution/notices/` via `just notices` / `hc --licenses`. No top-level NOTICE file. herdr-app is also Apache-2.0. |
| **Paseo** | **Apache-2.0** for Paseo's own code (root and per-package LICENSE: "Except for those third-party components, Paseo is licensed under the Apache License, Version 2.0"). Was **AGPL** before **0.7.0 (2026-08-31)**: CHANGELOG "Changed the project license to Apache-2.0 (#3944)"; later "Fixed Nix packages reporting the AGPL license instead of Apache-2.0 (#7415)". | Third-party portions under MIT: `packages/react-native-enriched-markdown` (Software Mansion), `packages/expo-two-way-audio` (Cantab Research), `packages/highlight/src/astro`, `packages/highlight/src/hcl` (Marijn Haverbeke), `plugins/openrouter-host-usage-source`, `plugins/worktree-include`. No FSL/BSL found. **Code from tags before 0.7.0 is AGPL-3.0.** |
| **T3 Code** | **MIT** (Copyright 2026 T3 Tools Inc.) | Contains `.repos/alchemy-effect` (Apache-2.0 with a NOTICE) — a reference checkout; don't copy from it without honouring its NOTICE. |
| **Orca** | **MIT** (Copyright 2026 Lovecast Inc.) | Bundles shadcn MIT notice in `resources/licenses/`. |

### 3.2 Compatibility matrix (Qursor stays MIT)

| Component → mode | Separate process (spawn binary, talk over socket) | Link as library (Cargo / npm dep) | Vendor (copy source into repo) | Fork (maintain modified copy) |
|---|---|---|---|---|
| **herdr-core (Apache-2.0)** | OK. No obligations unless you **distribute** the binary; then ship its LICENSE and its notices (`hc --licenses` output / `distribution/notices`). | OK. Combined binary may be distributed with Qursor still MIT for Qursor's files; include Apache-2.0 text + all transitive notices (ghostty MIT, simdutf, highway, wuffs, zig, uucode, musl). Apache §3 patent licence; patent-termination clause applies to you. | OK. Keep Apache-2.0 headers/LICENSE in the vendored dir (§4a), keep any NOTICE (§4d — none at top level today), **mark modified files** (§4b). Those files stay Apache-2.0, not MIT. | OK, same as vendor. Fork stays Apache-2.0; your changes may be Apache or MIT. State changes. |
| **Paseo ≥ 0.7.0 (Apache-2.0)** | OK, same as herdr. | OK; same notice duties, plus the MIT third-party sub-packages' notices. | OK; same as herdr; keep MIT notices of the third-party sub-packages you copy. | OK. **Never pull from pre-0.7.0 history** (AGPL-3.0: vendoring/forking that into an MIT desktop app would force AGPL on distribution and on network use). |
| **Paseo < 0.7.0 (AGPL-3.0)** | Running unmodified as a separate process is legally possible, but if Qursor offers it over a network you must provide source of *modified* versions. Avoid. | **Incompatible** with keeping Qursor MIT. | **Incompatible.** | **Incompatible.** |
| **T3 Code / Orca (MIT)** | OK. | OK; include their copyright + permission notice. | OK; keep the MIT notice with the copied code (one THIRD_PARTY_NOTICES entry suffices). | OK. |

**NOTICE / attribution obligations Qursor must add when it distributes anything from these:**
1. A `THIRD_PARTY_NOTICES` (or `LICENSES/`) file shipped inside the app bundle and the VPS runtime
   archive, containing the full Apache-2.0 text, each MIT copyright line, and any upstream NOTICE
   contents verbatim (Apache §4d). herdr-core's `just notices` output can be included as-is if its
   binary is shipped.
2. "Prominent notices" on files you change in vendored/forked Apache code (§4b).
3. Do not use "herdr", "Paseo", "T3", "Orca" marks to name Qursor features (Apache §6; MIT grants no
   trademark rights). Same for "Claude Code" (Anthropic: you may say a product "runs Claude Code",
   not use the name/logo in your product name).
4. Add `license = "MIT"` to the Rust crates and consider `cargo-deny`/`cargo about` as herdr does
   (`deny.toml`) so new deps cannot introduce AGPL/GPL silently.

---

## 4. Security model for the MVP (single trusted user, one VPS)

### 4.1 The honest threat model
- **Anything that can talk to the runtime can run commands as the runtime user.** herdr
  `docs/security.md`: "Core runs commands with your account's access. It is not a sandbox or a
  permission broker for agents. Anyone who can connect to its API can run commands, read and change
  files, and control its terminals with that access." and "Do not expose the socket or forward the
  raw API to people you would not trust with a shell on that machine."
- **Agents run as the same Linux user and can read the runtime's secrets.** Paseo SECURITY.md: "A
  same-user process can read this credential, so the password protects against network clients and
  other OS users, not processes running as the daemon user." and "Coding agents and terminals run as
  the daemon user and can still read `$PASEO_HOME` directly." herdr: "Other programs running as your
  account are part of the trust boundary." The same is true of Qursor's vault (ADR-0127) and of the
  core's WebSocket secret.
- **State is sensitive.** herdr: "terminal output and saved screens may contain secrets. State is
  not encrypted by core."

### 4.2 Transport (VPS ↔ desktop)
| Option | Verdict |
|---|---|
| **SSH tunnel / `ssh -L` or SSH-stdio transport to a loopback/unix-socket core** | **Recommended for MVP.** herdr's model: "SSH handles login, host keys, and encryption … Core does not add another encryption layer or authenticate a remote user itself." Qursor already owns an SSH pool. No public port. |
| Direct TLS on a public port | **Not for MVP.** Needs a real auth layer (per-device keys, rate limiting, revocation, Host/Origin checks against DNS rebinding — see Paseo's Host allowlist). One bug = remote shell. |
| E2E relay (Paseo-style Noise NK, QR pairing) | Good later for mobile/no-SSH access; relay must be untrusted by design (Paseo: "The relay is designed to be untrusted"; protected mode, counters, no legacy fallback by default). Larger surface and a hosted service to run. Phase 2+. |
| Tailscale/WireGuard to a loopback core | Acceptable alternative to SSH; still keep the core bound to loopback/unix socket and authenticated. |

Rule: **never expose terminal access publicly** — no `0.0.0.0` bind, no reverse-proxy of the raw
API, no "share link" to a terminal.

### 4.3 Local endpoint
- Prefer a **unix socket** in `$XDG_RUNTIME_DIR/qursor/` (else `~/.local/state/qursor/`), directory
  **0700**, socket 0600, refuse symlinks, check `SO_PEERCRED` uid == own uid. (herdr does 0700
  dirs and refuses symlinks.) The current 127.0.0.1 WebSocket (ADR-0127) is reachable by every
  local user and some forwarders (Paseo: "Loopback is reachable by other users on the machine"); on
  a VPS keep the first-frame secret, write it 0600, and keep the Origin allowlist.
- Run the runtime as a **dedicated unprivileged user**, never root (herdr: "Do not run core as root").

### 4.4 Tokens and secrets
- Qursor's own pairing/device tokens: 0600 files in a 0700 dir or the OS keyring on the desktop
  side; store only hashes server-side; rotate on re-pair; revoke per device.
- **Provider credentials are the CLIs' business.** Qursor must not read or copy
  `~/.claude/.credentials.json`, `~/.codex/auth.json`, `~/.gemini/oauth_creds.json`; the user logs
  in inside the PTY. (Also required by Anthropic's "collect, store, or intermediate" clause.)
- Keep separate high-value secrets (deploy keys, cloud creds, Qursor vault) **out of the agent
  user's reach** if they matter: a second Linux user for the core, agents spawned as an agent user
  via a small privileged helper or `systemd-run --uid`, or accept and document that same-user agents
  can read them. MVP: document it plainly; Phase 2: split users.
- Exclude runtime state from backups/snapshots where it holds secrets (herdr advises the same for
  `home.json`).

### 4.5 Audit logging
- Append-only JSON-lines log in the state dir (0600): client connect/disconnect (device id, peer
  uid, source = ssh/local), session create/kill, schedule fired, which agent + args + cwd, approval
  decisions, policy changes, secret access by name (never values). Do **not** log PTY bytes by
  default (they contain secrets); journald for service lifecycle. Rotate with size caps.

### 4.6 Prompt injection and cross-agent delegation
- Treat everything an agent reads (repo files, issues, web pages, another agent's output) as
  untrusted. An agent that can call Qursor's API to start/steer other agents is a privilege
  escalator: a poisoned README can fan out.
- MVP boundaries: (1) agents get **no** access to the core control socket by default (don't put
  its path/secret in their env; scrub `QURSOR_*` from child env); (2) delegation, if offered, goes
  through a narrow per-session capability (e.g. "may spawn ≤N children in this worktree with this
  agent profile"), never the owner API; (3) child inherits **equal or fewer** permissions than the
  parent; (4) irreversible actions (push, deploy, delete, spend) stay behind a human confirmation,
  even in scheduled runs — a run that needs approval waits and notifies, it does not auto-approve;
  (5) scheduled routines run with a stored, reviewable policy (agent, permission mode, workdir,
  budget, time limit), not with "dangerously skip permissions" by default; (6) do not auto-run
  setup scripts from untrusted repos (Paseo gates `paseo.json` setup for foreign PR checkouts).
- Use each CLI's own sandbox/permission modes as the inner layer (Claude permission modes/sandbox,
  Codex sandbox modes, Gemini sandbox); Qursor's policy is the outer layer.

### 4.7 Resource limits (systemd)
- Run the core as a **systemd user service** (`loginctl enable-linger <user>` so it survives
  logout) under a slice, e.g. `qursor.slice`, with each agent session in its own transient scope
  (`systemd-run --user --scope --slice=qursor-agents.slice -p MemoryMax=… -p CPUQuota=… -p
  TasksMax=…`). Set `MemoryHigh`/`MemoryMax`, `CPUWeight`/`CPUQuota`, `TasksMax` (fork bombs),
  `IOWeight`; a global cap on concurrent agents and a per-run wall-clock timeout; disk quota or a
  separate filesystem for worktrees.
- Service hardening that does not break agents: `NoNewPrivileges=yes`, `PrivateTmp=yes`,
  `ProtectSystem=strict` + `ReadWritePaths=` (workspaces, state, CLI config dirs), `ProtectHome=` is
  usually too strict because CLIs live in `~`. `KillMode=control-group` so stopping the service
  leaves no orphans (matches the repo's kill-on-quit rule; the VPS mode replaces "quit" with an
  explicit "stop all").
- Budget guard: stop scheduling new runs when a provider reports limits reached, rather than
  retrying in a loop (also keeps usage "ordinary").

### 4.8 Multi-user / company (later)
- One Linux user (or container/VM) **per human**, each with their own provider logins — never a
  shared subscription. Team/Enterprise plans or API keys/Bedrock/Vertex for the org.
- The runtime then needs real authn/authz (per-user identities, roles), and a hosted offering of
  Claude Code falls under Anthropic's Commercial Terms ("Each end user must authenticate with their
  own …").

---

## 5. Sources (all accessed 2026-12-04)

Primary, fetched:
- https://code.claude.com/docs/en/legal-and-compliance
- https://code.claude.com/docs/en/authentication
- https://code.claude.com/docs/en/agent-sdk/overview
- https://www.anthropic.com/legal/consumer-terms (effective Oct 8, 2025)
- https://support.claude.com/en/articles/15036540
- https://github.com/openai/codex (cloned, commit 2026-12-04): `codex-rs/cli/src/main.rs`, `codex-rs/cli/src/login.rs`, `codex-rs/config/src/types.rs`, `codex-rs/login/src/auth/manager.rs`
- https://github.com/google-gemini/gemini-cli (cloned, 2026-12-04): `docs/resources/tos-privacy.md`, `docs/get-started/authentication.mdx`, `docs/resources/quota-and-pricing.md`, `packages/core/src/services/keychainService.ts`, `packages/core/src/config/storage.ts`
- https://github.com/anomalyco/opencode (cloned, 2026-12-04): `services/site/src/docs/v1/content/providers.mdx`, `services/site/src/docs/content/claude-agent.mdx`
- Local: herdr-core `docs/security.md`, `distribution/notices/README.md`, `Cargo.toml`; Paseo `SECURITY.md`, `LICENSE`, `CHANGELOG.md`; T3 Code / Orca `LICENSE`; Qursor `LICENSE`, `package.json`, `SECURITY.md`, `specs/adr/0127-sessions-run-in-a-core-outside-the-app.md`

Secondary (search snippets / press; hosts unreachable from the sandbox):
- https://developers.openai.com/codex/auth ; https://developers.openai.com/codex/auth/ci-cd-auth ; https://developers.openai.com/codex/noninteractive
- https://openai.com/policies/row-terms-of-use/ ; https://openai.com/policies/business-terms ; https://help.openai.com/en/articles/11369540-codex
- https://flaviocopes.com/sign-in-with-chatgpt/ ; https://thenewstack.io/sign-in-with-chatgpt/
- https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access ; https://venturebeat.com/technology/anthropic-cracks-down-on-unauthorized-claude-usage-by-third-party-harnesses ; https://winbuzzer.com/2026/02/19/anthropic-bans-claude-subscription-oauth-in-third-party-apps-xcxwbn/ ; https://falcao.org/posts/anthropic-claude-access-crackdown-ecosystem-fallout/
- https://x.ai/news/grok-build-cli ; https://gigazine.net/gsc_news/en/20260515-grok-build-beta/ ; https://www.eweek.com/news/xai-grok-build-coding-agent/
- https://github.com/eve-horizon/eve-horizon/issues/11 (Codex refresh-token race, community)
