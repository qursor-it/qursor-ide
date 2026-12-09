# ADR-0153 — "Continue with" waits for the end of the turn

**Status.** Accepted (2026-12-09). Supersedes ADR-0150 §4 (a turn in progress
is refused), for F53. As Orca's pending harness switch.

## Decision

1. While the source agent works, "Continue with <Agent> when this turn ends"
   records the wish in the renderer's memory only, and the row shows it.
2. At the next status change to waiting or stopped, the renderer asks once.
   The core still decides: a `Conflict` (a permission prompt, which also shows
   as waiting, or a busy target, ADR-0152) keeps the wish, shows the reason
   under the row, and asks again every 15 seconds.
3. The same item cancels it, and so does deleting or closing the session. No
   timeout. Quitting the app drops it: a switch that fires after the human left
   would surprise them. A wish that fires while the human looks elsewhere does
   not move the view.
4. The core keeps no pending state and no row.

## Consequences

- Every agent has a turn-end signal already (Claude's hooks and title, Codex's
  run-state title, OpenCode's plugin status).
- A wish is lost on reload.
