# ADR-0173 — Projects sidebar

## Context

Switching between projects and chats repeatedly required reopening a dialog.

## Decision

Supersede the temporary Projects directory in ADR-0162. Use the shared resizable left sidebar in Sessions. Keep the Projects toggle independent of Git and Servers.

## Consequences

The open sidebar uses workspace width. Collapsing it restores that space without interrupting pending handoffs or losing the filter.
