# ADR-0172 — Opt-in native session continuity

Amends ADR-0165 and ADR-0166.

## Context

A bounded transcript cannot recover a provider's working state.

## Decision

Keep local text replay by default. Allow explicit native persistence per
thread and scope confirmed cursors to the same checkout and configuration.
Prefer a new text-only session if native continuity is not supported.
Do not request native memory on turns with attachments.

## Consequences

Provider logs may remain after removal of local history. New sessions and
recovery can resend bounded text. Changed files are independent of history.
