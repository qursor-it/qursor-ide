# ADR-0138 — A host's folder is picked over SFTP, not by its core

**Status.** Accepted (2026-12-07). Decided by an independent review before the
code was written. Follows ADR-0136 and ADR-0137.

## Context

"New agent session…" on a host asks for a folder on the server. Typing an
absolute path is slow and easy to get wrong. The local core already lists a
server's folders for the SFTP panel (F47), on the pooled SSH login that the
core tunnel to the host also uses. The host's core has no method that lists a
folder.

## Decision

1. **The dialog has a Browse button.** It lists the folders of the path in the
   field (or the server's start folder) with the local core's `sftp.list`.
   Files are not shown. A row puts its path in the field and lists it; `..`
   goes up. The path field stays the one source of truth: typing still works.
2. **Nothing is listed until Browse is pressed.** Opening the dialog does not
   ask the server.
3. **The host's core gets no filesystem method.** A listing there would let
   anything that holds the core's secret map the server's disk, and it would
   gain nothing over SFTP with the human's own login.

## Consequences

- No Rust change and no protocol change: the picker reuses `sftp.list`, its
  2000-entry cap and its cache key.
- A Browse with no core tab open can leave a pooled SSH login alive for a
  while. It is the same login Start opens.
- The rows are buttons, so Tab and Enter work in the list.
