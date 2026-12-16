# ADR-0166 — Use the local Claude Code executable for user-initiated chat

Accepted 2026-12-16. Supersedes only ADR-0165's terminal-only treatment of
Claude Code in F54. The terminal remains available.

## Context

[Anthropic's product terms](https://code.claude.com/docs/en/legal-and-compliance)
distinguish an end user signing in directly to an unmodified Claude Code
installation from a third party handling credentials. The [billing
guide](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)
describes subscription usage for print mode with Claude plan sign-in.
Using an API key can change the billing source.

## Decision

Use the user's own Claude Code executable and profile. Leave all sign-in
and account management to Claude Code. The subscription chat path checks
`claude auth status --json` before listing aliases and again before each turn.
Refuse ambiguous authentication and alternate provider overrides. Keep the
original terminal available for all native authentication methods.

Each explicit send starts a fresh [print-mode](https://code.claude.com/docs/en/headless)
process with JSON streams over stdio. Disable tools, commands and workspace
customizations using [official CLI flags](https://code.claude.com/docs/en/cli-reference).
Reuse F54's request ownership, timeout, cancellation and sharing rules.
Never read login files, proxy credentials, launch an SDK or retry via API.

## Consequences

The CLI must support the requested flags. Its published aliases do not
guarantee that a given plan can use a model. Account policies, managed
customizations, rate limits and credit overages remain under provider control.
The authentication check cannot promise a zero-cost turn. Distribution of
a product running Claude Code requires review of Anthropic's commercial
terms, including its authentication, billing and branding conditions.
