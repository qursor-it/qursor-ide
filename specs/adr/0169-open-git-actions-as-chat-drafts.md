# ADR-0169 — Open Git actions as chat drafts

Accepted 2026-12-16. Amends ADR-0078 for F31 and F35.

## Context

Reviewing a pull request or resolving a conflict needs the right checkout
and a task description. A unified chat can show the user that description
before an agent receives it.

## Decision

Open a new conversation in the original project for every Git or pull
request launch. Keep the requested worktree as its checkout. Use the same
checkout for model selection and for each turn. The backend validates the
folder against the project's registered checkouts.

Keep the review brief's existing untrusted-data rules. Fill the composer
with the prepared review or Git request, leaving it editable until Send.
Opening a checkout alone starts with an empty composer. A Git launch
keeps its origin so the user can return to the repository.

## Consequences

The user can inspect the prompt, mode and model before any inference.
Drafts remain in memory. An unavailable checkout must fail explicitly.
Existing terminal sessions retain their own lifecycle and worktree pins.
