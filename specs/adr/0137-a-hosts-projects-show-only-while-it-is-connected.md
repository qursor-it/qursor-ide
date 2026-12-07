# ADR-0137 — A host's projects show only while it is connected

**Status.** Accepted (2026-12-07). Decided by an independent review of P3's
second slice before the code was written. Follows ADR-0136.

## Context

A host's projects live in its core's database (ADR-0136). The Workspace sidebar
shows local projects, and about 85 commands and every side panel read this
computer's disk for the project in the route. The app never connects to a
server by itself (ADR-0132).

## Decision

1. **The list comes from the host.** `project.list` on the host's core returns
   its projects, in the same shape as the app's. It is asked only on a
   connection that a core tab already has; the sidebar never opens one.
2. **One section per connected host**, under the local projects, with the
   server's name as its header. Its rows have no drag, group, sort or menu.
3. **A host project has its own route**, `/hosts/$serverId/projects/$hostProjectId`.
   Its params are not `id` or `projectId`, which is what every local surface
   reads through `useActiveProject`. So no local command gets a host project's
   id, by construction.
4. **The side panel says "Not available on a remote host."** on that route,
   in every tab.
5. The page lists the project's live agents (a click opens or shows its tab in
   Server mode) and starts a new one in that folder.

## Consequences

- A host's section goes away when its last core tab closes, because the
  connection is dropped then. Showing a disconnected host is later work.
- Ended sessions of a host project are not listed: the host keeps no index the
  app reads.
