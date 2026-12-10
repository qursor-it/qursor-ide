# ADR-0154 — What the real window showed about "Continue with"

**Status.** Accepted (2026-12-10). Amends ADR-0150 §2 and its Windows
consequence, ADR-0151 §3, and ADR-0153 §2 and §3, for F53. Each point was
decided by an independent review after a manual QA of F53 in the real app on
Windows, with real Claude Code 2.1, Codex 0.174 and OpenCode 1.18.

## Context

The slices of F53 were written where no real agent could run. On a real
machine five things went wrong: a Claude session with a background shell was
handed over mid-work; a wish that fired while the human looked at another
session started nothing; every handoff from OpenCode 1.18 failed as "a 2.x
store"; a Codex session started by a handoff was titled with the handoff's
preamble; and the Windows argv budgets had never been tried.

## Decision

1. **Claude's background work is part of the turn** (amends ADR-0153 §2). The
   core refuses a Claude source whose hooks report background tasks or crons
   (`busy`), as it already refused such a target (ADR-0152 §4). The renderer
   cannot see `busy`, so a choice made at the turn's end that the core refuses
   with `Conflict` becomes a waiting wish, with the same reason under the row
   and the same retry every 15 seconds, unless another wish is waiting.
2. **A wish that fires elsewhere starts in the background** (amends ADR-0153
   §3). The view still does not move. The target starts the way a delegation
   does (F50): headless, in the offscreen pane, with the handoff as its first
   message. Its row shows it, and its unseen mark says when its turn ends. An
   earlier session that takes the delta (ADR-0152) is restarted the same way.
3. **OpenCode 2.x is told by rows, not tables** (amends ADR-0151 §3). 1.18
   creates the 2.x tables empty and still writes `message` and `part`. The 1.x
   tables are read when both exist and `session_message` has no rows; a store
   whose `session_message` has rows is 2.x, since its migrated 1.x tables stop
   changing.
4. **Codex's automatic name is not a title** (ADR-0150 §2). Codex names a
   session from the start of its first message, which here is the handoff's
   preamble. That name is ignored, so the session takes the
   `Continued from <Agent>: <title>` line like a Claude one; a name the user
   gives still wins. The flattened shape's ` // ` before that line is dropped
   too.
5. **The Windows budgets are tried** (ADR-0150, Consequences). Tests on
   Windows send a 6,000-byte flattened handoff through npm's own `.cmd` shim and
   `cmd.exe`, and a 24,000-byte one with line breaks, quotes and backslashes to
   an `.exe`; both arrive whole.

## Consequences

- A busy Claude session waits longer before it hands over: until its
  background work ends, which a dev server or a loop may never do by itself.
  The row says so in its own words ("has background shells or loops
  running"), so the human knows to stop them.
- A store that went to 2.x and back to 1.18 keeps rows in `session_message`
  and is refused for good. Deciding per session would read it; that waits
  until someone has such a store.
- A wish that fires while the human is away runs an agent nobody is watching,
  as a delegation or a routine does; the row and the unseen mark are how they
  find out.
- If a later OpenCode 1.x writes both table sets, its handoff is refused, not
  stale.
- Unrelated to F53 but in the same QA: on a first run the desktop indexer did
  not watch a Codex store whose profile the agent probe had just seeded; the
  watcher now reconciles against the profiles table every 5 seconds.
