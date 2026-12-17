# ADR-0179 — Global access for interactive chat

Supersedes the per-thread grant in ADR-0176 and amends ADR-0168 and ADR-0178.

## Context

Repeated mode selection obscures the user's intended default across providers.

## Decision

Ask once before enabling extended access across projects and restarts. Store
the decision locally and allow changing it in Settings → Agents. Rust checks
the preference on each extended turn. Keep the existing restricted Auto
policy until confirmed. Exclude delegated jobs and Plan. The composer has
no permission selector. /plan and /auto change planning state locally.

Codex runs with Full Access. Claude automatically approves validated workspace
reads and edits. Keep host approval for external MCP operations. ACP accepts
unambiguous one-time read, search and edit proposals. Use build for OpenCode
and prefer auto when available for Antigravity. Preserve provider policies
and confirmation for other requests. Only configured, eligible MCP servers
start automatically and /mcp can narrow that set.

## Consequences

Trusted servers can run code as the user. Codex can change or disclose files
outside the checkout. Disabling access changes subsequent turns. It does
not interrupt a running process or undo external effects.
