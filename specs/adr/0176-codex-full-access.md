# ADR-0176 — Explicit Full Access for Codex chat

Amends ADR-0170 for F54.

## Context

A user may need Codex to work across sibling directories or use networked
tools without repeated sandbox escalation prompts.

## Decision

Offer Full Access only for Codex after a warning and explicit confirmation.
Use danger-full-access and never for normal sandbox approvals. Verify the
effective policy before submitting a prompt. Unexpected approval requests
remain subject to rejection. Preserve the workspace writer lock, checkpoints,
session identity checks and manual confirmations in Locus.

Keep the grant in memory for the current thread and checkout. Changing
provider, checkout or restarting requires fresh consent. Never infer a grant
from a draft, restored history or a team assignment.

## Consequences

The CLI can access files outside the workspace and the network with the
user's OS permissions. Workspace checkpoints cannot undo external changes.
