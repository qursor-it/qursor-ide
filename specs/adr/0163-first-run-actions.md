# ADR-0163 — First-run actions

## Context

The first-run mark stops after seven seconds. Two pulsing tiles compete for attention.

## Decision

Use the existing looping 64px mark, a primary folder button and a secondary
history menu. This supersedes the first-run action and motion choices in
ADR-0067, ADR-0068 and ADR-0160.

## Consequences

Only the mark moves in the welcome area. It follows the existing focus and
motion settings. Folder selection and import keep their existing handlers.
