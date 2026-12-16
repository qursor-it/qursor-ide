# ADR-0174 — Shared sidebar visibility

## Context

Switching modes or opening a canvas could undo the user's choice to hide the sidebar.

## Decision

Supersede the independent Projects toggle in ADR-0173 and the separate canvas library visibility in ADR-0162. Use the persisted collapsed state from ADR-0115 for all four modes.

## Consequences

Changing modes preserves available workspace width. Selecting the active mode again or focusing project search can explicitly reopen the sidebar.
