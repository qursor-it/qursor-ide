# ADR-0170 — Auto and Plan in workspace chat

Accepted 2026-12-16. Supersedes the mode defaults in ADR-0168.

## Context

Users need consistent controls across providers and fast switches.

## Decision

Open each thread in Auto with the workspace controls from ADR-0168.
Plan requests a proposal and declines interactive permissions. Retain the
chosen mode across provider switches. Missing modes fail closed to Plan.
Cache discovery per project and checkout in the current window, including
failures. Allow a manual refresh in Settings. Check permissions on every send.

## Consequences

Account or installation changes may require refresh. Local ACP policy
still applies. Discovery must never submit a user prompt.
