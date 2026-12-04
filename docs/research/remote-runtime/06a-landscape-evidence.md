> **Sintesi (it).** Panorama di progetti, prodotti e paper per ogni direzione di differenziazione
> (ricerca web del 2026-12-04, soprattutto risultati di ricerca e pagine dei vendor; le voci non
> verificate sono marcate). Le conclusioni sono in `06-competitive-landscape.md`.
> Il resto del documento è il rapporto originale, in inglese.

# 07 — Differentiation landscape for Qursor IDE (as of 2026-12-04)

Scope: where an OSS (MIT), self-hosted, terminal-first, multi-provider ADE that runs the
official agent CLIs (Claude Code, Codex CLI, OpenCode) in PTYs, with a headless Rust core on
the user's own Linux VPS, can still differentiate. herdr, T3 Code, Orca and Paseo are
excluded (analysed elsewhere).

Method: web search plus a few direct fetches (Claude Code Remote Control docs, Superset
README). No host was blocked by the proxy. Most claims come from vendor pages or search
snippets; anything not confirmed from a primary source is marked **[unverified]**.

## 1. Landscape table

| Project | Category | OSS / license | Runs where | Official CLI with personal subscription? | Relevance to Qursor |
|---|---|---|---|---|---|
| Claude Code Remote Control (`claude remote-control`) | first-party remote access | proprietary | user's machine; phone/web relay via Anthropic | yes, it *is* the CLI (all plans; Team/Ent admin toggle) | **High.** Server mode: up to 32 concurrent sessions (`--capacity`), `--spawn worktree`, push notifications for permission prompts, approvals from phone. Docs tell you to run it in tmux on a remote box. Claude-only. https://code.claude.com/docs/en/remote-control |
| Claude Code cloud scheduled tasks (ex-"routines") | first-party scheduling | proprietary | Anthropic cloud or org self-hosted runner | yes (Pro/Max/Team/Ent; plan list varies by source) | **High.** Cron, API and GitHub triggers; created via web, Desktop or `/schedule`. Cloud minimum interval 1 h (per a comparison table). https://code.claude.com/docs/en/routines , https://code.claude.com/docs/en/web-scheduled-tasks |
| Claude Code self-hosted environments (`claude self-hosted-runner`) | first-party BYO compute | proprietary | runners in your network, outbound-only; inference at Anthropic | org usage (public beta, org admin setup) | **High.** Anthropic already offers "sessions on your own server". Claude-only, org-oriented. https://code.claude.com/docs/en/self-hosted-environments |
| Claude Code managed settings / hooks | first-party policy | proprietary | local | yes | Medium. Managed policy that users can't override, plus audit logs on Enterprise (via BankInfoSecurity, **[secondary]**). |
| OpenAI Codex app-server | first-party protocol | Apache-2.0 (openai/codex, codex-rs/app-server) | local / SSH host | yes (ChatGPT plans) | **High.** JSON-RPC 2.0 over stdio, Unix socket, experimental WebSocket; `generate-ts` schema. Structured alternative to PTY scraping. https://developers.openai.com/codex/app-server |
| Codex remote connections / mobile | first-party remote access | proprietary apps | SSH devbox or always-on host | yes | **High.** Phone sends prompts and approvals to a host; SSH projects run on the remote. Codex-only. https://developers.openai.com/codex/remote-connections . A `codex remote-control` daemon is **[unverified]** (third-party blog only). |
| Codex cloud | hosted agent | proprietary | OpenAI-managed VM per task | ChatGPT Plus/Pro/Business/Ent/Edu | Low. No self-hosted runner found. https://help.openai.com/en/articles/20001545-using-codex-cloud |
| Ona (ex-Gitpod) | enterprise agent platform | proprietary | customer VPC | own agent | Medium. "Veto" kernel guardrails, command deny lists, audit logs. OpenAI acquisition (June 2026) and Ona Cloud shutdown (Oct 2026) are **[unverified]** (secondary/competitor sources). https://www.theregister.com/2025/09/03/gitpod_rebrands_as_ona/ |
| Zed ACP (Agent Client Protocol) | protocol | Apache-2.0 | local (stdio JSON-RPC) | adapters wrap the official SDKs (claude-code-acp, codex-acp) | **High.** De-facto editor-to-agent protocol, many agents listed. https://zed.dev/acp , https://zed.dev/blog/claude-code-via-acp . "~50 agents in registry" **[unverified]**. |
| A2A (Agent2Agent) | protocol | Apache-2.0, now under AAIF/Linux Foundation | n/a | n/a | Low-medium. v1.0 March 2026; IBM's older "ACP" (Agent *Communication* Protocol, not Zed's) merged into A2A in Aug 2025. Built for enterprise agent-to-agent services, not coding CLIs. https://linuxfoundation.org/press/a2a-protocol-surpasses-150-organizations-lands-in-major-cloud-platforms-and-sees-enterprise-production-use-in-first-year |
| Google Jules | hosted async agent | proprietary | Google cloud | Google plan, own agent | Low. Has CLI (`@google/jules`) and API. https://blog.google/technology/google-labs/jules-tools-jules-api/ |
| GitHub Copilot coding agent / Agent HQ | hosted multi-vendor agents | proprietary | GitHub Actions infra | Claude and Codex agents via Claude Agent SDK / Codex SDK, billed as Copilot credits, **not** personal Claude/ChatGPT subs | Medium. Multi-provider "mission control" on GitHub. https://github.blog/news-insights/product-news/pick-your-agent-use-claude-and-codex-on-agent-hq/ |
| Cursor Cloud Agents (ex-background agents) | hosted + self-hosted workers | proprietary | Cursor cloud; self-hosted workers GA March 2026 (agent loop and inference stay in Cursor cloud) | Cursor plan | Medium. https://cursor.com/blog/self-hosted-cloud-agents |
| Warp Oz | multi-harness cloud orchestration | proprietary | Warp-hosted or self-hosted | runs Claude Code and Codex as "harnesses" (auth model **[unverified]**) | **High.** Closest commercial match: one control plane, governance policies, audit logs, cross-harness "Agent Memory" (research preview); Warp Agent parent can spawn Claude/Codex subagents. https://warp.dev/blog/multi-harness-cloud-agent-orchestration |
| Kiro (AWS) + Kiro autonomous agent | IDE + hosted frontier agent | proprietary | local + AWS | own agent | Low. Steering files, hooks, persistent learned context. https://aws.amazon.com/ai/frontier-agents |
| Coder (AI Bridge = AI Gateway, Agent Boundaries = Agent Firewall) | self-hosted workspaces + governance | AGPL-3.0 core; governance is a paid Premium add-on | self-hosted | any agent inside workspace | **High** as governance benchmark: process-level firewall with allowlists + audit, central LLM gateway with token logs. GA in v2.30. https://coder.com/blog/launch-dec-2025-agent-boundaries |
| Conductor (Melty Labs) | local parallel-agent GUI | proprietary, free | macOS Apple Silicon; "Conductor Cloud" announced | yes (Claude Code login incl. Pro/Max, Codex) | Medium (crowded segment). https://www.conductor.build |
| Vibe Kanban (BloopAI) | kanban orchestrator | Apache-2.0 | local (web UI) | yes, wraps ~10 CLIs | Medium. Worktree per task, sequential/parallel agents, central MCP config. https://github.com/BloopAI/vibe-kanban |
| Crystal → Nimbalyst (Stravu) | local parallel-agent GUI | Crystal OSS, deprecated Feb 2026; Nimbalyst OSS (license **[unverified]**) | desktop + iOS companion | yes | Low-medium. https://github.com/stravu/crystal |
| Sculptor (Imbue) | local parallel agents in Docker | MIT | macOS/Linux local | yes (Claude Code, Pi, any terminal agent) | Medium. https://imbue.com/sculptor/ |
| Superset (superset-sh) | terminal-first parallel agents | MIT per current README (product is called "Paradev" there; earlier sources said ELv2) | macOS, experimental Linux; remote machine (Pro) / cloud machines (Team) | yes, ~12 CLIs | **High.** Nearest OSS peer: terminal-first, multi-provider, worktrees, remote host, mobile apps, MCP server for self-management. https://github.com/superset-sh/superset |
| claude-squad | tmux TUI | AGPL-3.0 **[license unverified]** | local tmux | yes | Low (commodity). https://github.com/smtg-ai/claude-squad |
| Agent Deck | tmux TUI | OSS (Go) | local tmux | yes (Claude, Gemini, Codex, OpenCode) | Low-medium: status detection, session fork with context inheritance, MCP mgmt. https://github.com/asheshgoplani/agent-deck |
| OpenHands (agent-server + SDK) | OSS agent + server | MIT core (per repo; SDK license **[unverified]**) | local / Docker / remote runtime API | **no**, own agent, API keys | Low-medium. https://docs.openhands.dev/sdk/arch/agent-server |
| Daytona / E2B | agent sandboxes | Daytona AGPL-3.0 (closed-source June 2026 claim **[unverified]**); E2B Apache-2.0 | cloud / BYOC / self-host | n/a (infra) | Low: substrate, not a competitor. https://e2b.dev/open-source |
| Happy Coder (slopus/happy) | mobile client for CLIs | OSS (MIT **[unverified]**) | wraps local CLI, E2E-encrypted relay | yes (Claude Code, Codex) | Medium: approvals from phone already free and OSS. |
| Omnara (YC S25) | mobile control | backend OSS, app proprietary | relay | yes | Medium. |
| PAL MCP (ex-Zen MCP) `clink` | cross-CLI delegation | OSS | local MCP | yes (CLI-to-CLI) | **High** for cross-agent: Claude Code ↔ Codex ↔ Gemini CLI subagents. https://github.com/BeehiveInnovations/pal-mcp-server |
| Orchestrator MCP / OpenAI codex-plugin-cc | cross-CLI delegation | OSS | local | yes (existing CLI logins) | High: Claude Code asks Codex and vice versa. |
| quotamux, AgentPool, subtask, agent-runway | quota-aware routing | OSS (small) | local | mixed; quotamux explicitly refuses first-party Claude Max | **High** for usage-aware delegation. https://pypi.org/project/quotamux/ , https://pypi.org/project/agentpool-cli |
| handoff, handoff-agent, cct, seshport, baton, session-sync, Carafe | context portability | OSS (small) | local | yes | Medium-high: Claude↔Codex↔OpenCode transcript handoff. |
| Memorix, agentmemory, memcp, Engram | cross-agent memory (MCP) | OSS (Memorix Apache-2.0) | local | yes | Medium. |
| Endor Labs Agent Governance, Permit.io coding-agents gateway, Cerbos Synapse, Backslash, Fiddler | agent governance | proprietary | SaaS/endpoint | n/a | Medium: command-execution policies (pattern + AI judge), tool-call authz, logs. https://docs.endorlabs.com/agent-governance/policies |

## 2. Per-direction classification

Key: (a) real technology gap · (b) crowded / commodity · (c) missing feature in Qursor (exists elsewhere; Qursor just lacks it).

### Cross-agent orchestration (agents of different providers delegating to each other) — **(b) at the MCP layer, (c) for Qursor, narrow (a) at the runtime layer**
- Covered as MCP tools: PAL `clink` (nested Claude→Codex→Gemini subagents), Orchestrator MCP, OpenAI's codex-plugin-cc, helix-agents.
- Covered commercially: Warp Oz multi-harness (Warp Agent parent only; Claude/Codex cannot be parents), GitHub Agent HQ (pick or several agents per task, no delegation between them).
- Gap that remains: delegation where the child is a **real, visible, interruptible PTY session** under the same supervisor (human can watch, approve, take over), across providers, self-hosted. MCP delegation tools run children headless (`-p`/exec), which (i) hides them from the human and (ii) since 2026-06-15 bills `claude -p` to the separate Agent SDK credit pool, not the interactive subscription bucket ([VentureBeat](https://venturebeat.com/ai/anthropic-reinstates-openclaw-and-third-party-agent-usage-on-claude-subscriptions-with-a-catch/), [GIGAZINE](https://www.gigazine.net/gsc_news/en/20260514-anthropic-claude-agent-sdk-credits)). That billing split is a structural reason a PTY-based orchestrator differs.

### Policy-based execution (declarative rules per project/server) — **(a) for OSS self-hosted multi-provider; (b) in enterprise SaaS**
- Enterprise: Coder Agent Firewall (process-level allowlist + audit, paid add-on), Ona Veto + deny lists, Endor Labs command policies with AI judge, Warp Oz governance policies, Claude Code managed settings.
- Each vendor CLI has its own permission system (Claude Code permissions/hooks, Codex approval modes + hooks, OpenCode permissions) with different formats.
- Research is active and unsettled: ContextCov (AGENTS.md → executable checks, arXiv 2603.00822), Tether (stateful policy engine, 2611.25599), "Deterministic Control Plane for LLM Coding Agents" (2606.26924), Hedwig (2605.11495), SWE-CC (agents violate ~45% of repo policies, 2610.06193 — figure from snippet **[unverified]**). arXiv IDs with 26xx prefixes were seen only in search results; not opened.
- Gap: one declarative policy file, enforced **outside** the agent (at the PTY/process/network boundary of the server), that compiles down to every CLI's native permission config and also enforces what the CLI cannot. No OSS self-hosted tool found doing this across Claude/Codex/OpenCode.

### Advanced scheduling (cron-like routines, usage-aware) — **(c) for plain cron; (a) only for usage-aware scheduling**
- Claude Code cloud scheduled tasks (cron + API + GitHub triggers), Desktop scheduled tasks (local), `/loop`; Cursor, Jules, Copilot agent are all trigger-driven. Plain cron on a VPS is trivial and Claude-only competitors already have it.
- Not found: a scheduler that defers/reschedules work into the next quota window across providers. That piece belongs with usage-aware delegation below.

### Context portability (move a task between providers) — **(b)**
- At least eight small OSS tools: handoff, handoff-agent, codex-claude-transfer, seshport, baton, session-sync, contextforge, Carafe, loghop. All admit it is best-effort summarisation; model state doesn't transfer. Agent Deck has fork-with-context.
- For Qursor this is (c): cheap to add because the core already owns the transcripts/PTYs, but not defensible on its own.

### Persistent project intelligence (learned memory across sessions/providers) — **(b)**
- Memorix, agentmemory, memcp, Engram, ai-memory (MCP memory servers); Warp Oz Agent Memory (cross-harness, preview); Kiro autonomous agent "learns from your PRs"; native memory in Claude Code/Codex; AGENTS.md as the converging convention. memctl shut down noting native memory made it redundant.
- Commodity, with first parties absorbing it.

### Human approval workflows (approve from any device, audit) — **(b) for single provider; (c) for Qursor**
- First-party: Claude Remote Control (push for permission prompts, phone/web), Codex mobile/remote connections (approvals from phone). OSS: Happy Coder (E2E-encrypted, Claude+Codex), Omnara, ntfy-hook DIY tools. Superset ships mobile apps.
- What is not covered: a **single** approval inbox across providers on a self-hosted server, with a durable, tamper-evident record of who approved what. That is mostly a Qursor feature gap plus the auditability point below.

### Usage-aware delegation (route by remaining subscription quota) — **(a), with a policy risk**
- Only small, young tools: quotamux (explicitly refuses Anthropic first-party Max/Pro), AgentPool (reads live limits across Codex/Claude/Cursor, MCP), subtask skill, agent-runway. No major product does it; Agent HQ and Cursor bill their own credits instead.
- Hard parts: quotas are undocumented and change (Codex moved to 5-hour + weekly windows; Anthropic split subscription vs Agent SDK credit on 2026-06-15). Reading usage must use what the official CLI itself shows (e.g. its own usage/status output), not scraped OAuth tokens — Anthropic banned subscription OAuth in third-party harnesses (Feb 2026, enforced April 4 2026; [The Register](https://www.theregister.com/2026/02/20/anthropic_clarifies_ban_third_party_claude_access)). Running the official interactive CLI in a PTY is the compliant path, which is exactly Qursor's architecture.

### Agent interoperability (ACP, A2A, MCP) — **(b) / standardised**
- MCP is universal. Zed's ACP is the de-facto editor↔agent protocol (Claude via claude-code-acp adapter on the Agent SDK, Codex via codex-acp). Codex additionally has its own app-server JSON-RPC. A2A v1.0 is for service-to-service enterprise agents (and absorbed IBM's "ACP" — a naming collision to note).
- For Qursor: (c). Speaking ACP/app-server as an *alternative* transport to PTY scraping is table stakes, not differentiation. Caution: ACP adapters for Claude go through the Agent SDK, which now draws from the separate SDK credit pool **[inferred from the credit-pool policy; not explicitly confirmed for claude-code-acp]**.

### Auditability — **(a) for OSS self-hosted cross-provider; (b) in enterprise**
- Enterprise SaaS has it per vendor: Coder AI Gateway (prompt/token logs), Agent Firewall audit, Ona audit logs, Warp Oz audit logs, Claude Enterprise audit logs, Endor Labs.
- Not found in OSS: a self-hosted, provider-neutral, append-only log of sessions, commands executed, files changed, approvals and who gave them, across Claude/Codex/OpenCode. Qursor's core already sits on every PTY byte, which makes this cheap for it and hard for MCP-level tools.

### AI safety / governance of agents in companies — **(b) commercially, crowded and enterprise-sales-driven**
- Coder, Ona, Endor Labs, Permit.io, Cerbos, Backslash, Fiddler, Warp Oz, GitHub (code scanning on agent PRs), Claude Enterprise. Papers listed above.
- Qursor should not chase "governance platform"; it should supply the primitives (policy + audit) that make it credible for a small team self-hosting.

### Integration with enterprise processes / existing infrastructure — **(b)**
- Agent HQ (GitHub issues→PRs), Jules API, Cursor self-hosted workers, Claude self-hosted runners and API/GitHub triggers, Coder (Terraform workspaces), Ona VPC, Warp Oz self-host. Heavy incumbents with sales teams.
- For Qursor: (c) at most — webhook/issue triggers are a feature, not a moat.

## 3. Where Qursor has the most defensible value (top 3)

1. **Provider-neutral policy + audit enforced at the runtime boundary, self-hosted.** One declarative policy per project/server, compiled into each CLI's native permission/hook config *and* enforced by the core at the process/PTY layer, with an append-only audit log of commands, file changes and approvals. Enterprise vendors (Coder, Ona, Warp Oz, Endor) do this behind paid tiers and per-vendor; no OSS terminal-first multi-provider tool does. Research (ContextCov, Tether, control-plane paper) shows the problem is open. Classification: (a).
2. **Usage-aware delegation and scheduling across personal subscriptions, done compliantly.** Route/defer work by remaining quota across Claude, Codex, OpenCode, using only the official interactive CLIs in PTYs (no OAuth token reuse, no `-p` that drains the SDK credit pool). Only small hobby tools exist, and the 2026 Anthropic policy changes push competitors that use SDKs/headless modes off subscriptions — Qursor's PTY architecture is the compliant path. Classification: (a), with policy risk to monitor.
3. **Supervised cross-provider delegation as visible PTY sessions on the user's server.** A Claude session can hand a subtask to a Codex/OpenCode session that the human can watch, approve and take over from any device, through one approval inbox. MCP delegation (PAL, Orchestrator MCP) runs children headless; Warp Oz is proprietary with a Warp-only parent; Claude Remote Control and Codex remote are single-provider. Classification: narrow (a) on the runtime; the delegation idea itself is (b).

Not recommended as differentiators: context portability, project memory, ACP/A2A support, plain cron, enterprise integrations, mobile approvals alone — all crowded or being absorbed by the vendors.

## 4. Threat note
Anthropic now ships most of the single-provider version of Qursor's remote story: `claude remote-control` server mode (32 concurrent sessions, worktree spawn, phone approvals, run in tmux on a VPS), cloud scheduled tasks, and self-hosted runners. Codex ships the equivalent via remote connections + app-server. Qursor's remaining edge is being **multi-provider, OSS, and self-hosted together** — each of the top-3 directions above leans on all three.

## 5. Unverified / not checked
- Ona acquisition by OpenAI and Ona Cloud shutdown; Daytona going closed-source; `codex remote-control` daemon; ACP registry size; claude-squad, Happy, Nimbalyst, OpenHands SDK licenses; Warp Oz auth model for Claude/Codex harnesses; SWE-CC 44.7% figure; 2026 arXiv papers (seen only in search snippets).
- Conductor Cloud details not fetched. Copilot coding agent pricing not checked beyond "AI credits".
