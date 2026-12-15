# ADR-0161 — A session activity map alongside the footer

## Context

The footer (ADR-0158) covers quick navigation. Following several agents
requires matching individual chips to the parent, including Claude workers
whose running metadata and read-only transcripts arrive independently.

## Decision

Add an on-demand map in the session header. Keep the existing footer and
approval path. Use the same delegation cache, terminal state and running
sub-agent poll. Show groups of at most eight around a fixed parent with
equivalent keyboard-accessible rows. An unindexed transcript has no route.
Animate state only inside the dialog and honour reduced motion.

## Consequences

There is no new command or persisted history. Retired IDs cannot be used to
infer a successful result. Native workers belong to the viewed parent only.
