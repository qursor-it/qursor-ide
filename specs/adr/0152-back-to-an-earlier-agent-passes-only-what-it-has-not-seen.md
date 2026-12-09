# ADR-0152 — Back to an earlier agent passes only what it has not seen

**Status.** Accepted (2026-12-09). Amends ADR-0150 §5 and its "later slice"
consequence, for F53. As T3 Code's `delta_since_target_last_seen`.

## Context

After A → B, continuing with A's agent started a third session with the whole
handoff, although A's own session already holds everything up to the handoff.

## Decision

1. **Chain.** From the source, follow the handoff origins back (at most 32
   steps, no cycles). The nearest ancestor of the chosen agent is the target. If
   there is none, a new session starts, as before.
2. **Marks.** `session_handoff_seen (session, seen session, position)` records
   how far a session has seen another's transcript (file bytes; OpenCode's part
   rowid). A delivery records it; an origin row implies it. Marks move when an
   agent's id is adopted.
3. **Delta.** Only the source's items after the mark cross, without a handoff
   the target itself wrote, under the same budget and redaction, with a
   preamble saying what changed since the target last saw the work. A
   transcript shorter than its mark crosses whole.
4. **Delivery to the earlier session.**
   - Working, waiting on a request, or Claude busy: `Conflict`.
   - Codex idle: `codex queue` into the live session, nothing restarts.
   - Claude or OpenCode idle: the core stops it (an idle session is resumed
     without loss, ADR-0128) and the renderer resumes it with the delta as its
     first message. Not typed into the PTY (ADR-0026 §4).
   - Not running: resumed with the delta.
5. `session.handoff` answers `resumed` (the id is the earlier session's) and
   `delivered` (Codex took it already).

## Consequences

- Ancestors only: descendants and siblings are never targets.
- A Claude or OpenCode session restarts to take the delta; its tab reattaches.
