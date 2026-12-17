# ADR-0177 — Project tools in the Sessions strip

## Context

Separate workspaces hide the project tree and the conversation during a review.

## Decision

Amend the navigation in ADR-0100, ADR-0103, ADR-0117, ADR-0162 and ADR-0174.
Put Git and Canvas on the project row menu and group their tabs with sessions.
Keep Projects visible and show activity on the rows. Keep Servers separate.
Retain existing checkout and board identities, persistence and save handling.

## Consequences

The tool pane owns refs or the project library. Closing a tool leaves terminals
running. The project sidebar can still be collapsed for more room.
