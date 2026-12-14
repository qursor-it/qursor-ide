# ADR-0158 — Delegates live in the shell footer

**Status.** Accepted (2026-12-14). Replaces the part of ADR-0125 that lists a
parent's delegates under its session header.

## Context

ADR-0125 lists a parent's live delegations in a strip under its session
header, one 28px row each. The strip costs a header row on every parent while
it works, and the delegates it lists are agents working beside the session,
the same kind of thing the shell footer already shows at its right end
(Claude's own sub-agents, F23). The human wants to see them there, with the
status dots the rest of the app uses.

## Decision

The shell footer shows the live delegations of the session in the route as
chips at its right end, before the running sub-agents, behind a hairline.

- **Which.** On a parent, its own delegates. On a delegate, its parent's
  delegates (its siblings and itself, marked as the current page), so the
  human can move between them. On any other route, none, and nothing is drawn.
- **Chip.** The shell chips' metrics: the agent's mark, the child's title or
  its brief until it has one, and a status dot. Blue stays reserved for
  "awaiting your approval" and "needs you". The tooltip names the agent, the
  state, what the child is doing and, when it differs, the brief; the state
  is also in the chip's text for screen readers.
- **Links, not tabs.** A chip opens the child's session. The chips are links
  in a labelled group after the footer's controls, like the running
  sub-agents, and never take the tab role. A delegation awaiting approval has
  no session yet, so its chip is not interactive: the approval dialog answers
  it.
- **Overflow.** Three chips at most; the rest fold into `+N`, a menu of the
  same rows.

The strip under the header is removed. The sidebar still nests delegates
under their parent, the one place that shows the delegates of parents the
human is not looking at, and the child keeps its "delegated by" strip, the way
back to the parent with the full brief.

## Consequences

A parent's header is one row shorter while it delegates. A delegate is
reachable from the footer of its parent and of its siblings, and still from
the sidebar. A finished delegation leaves the footer as it left the strip
(ADR-0125): nothing is persisted and nothing changes in the core.
