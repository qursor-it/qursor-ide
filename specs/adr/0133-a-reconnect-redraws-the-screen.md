# ADR-0133 — A reconnect redraws the screen

**Status.** Accepted (2026-12-06). Amends the last sentence of ADR-0130's
"Reattach" paragraph ("A socket reconnect without a reload does not ask for
another"). Decided by an independent review of the client and the core before
the code was written.

## Context

ADR-0130 sends a snapshot only to an xterm that has never had a byte. After a
dropped socket, the renderer re-attached every terminal with a plain
`terminal.attach`, so output written while it was disconnected never reached
the xterm: the human saw a gap. With the local core a drop is rare and short.
With a core tab (F51, ADR-0132) the socket goes over an SSH tunnel to a server
and can be down for minutes while the shell keeps running there.

## Decision

1. **A re-attach asks for a snapshot,** for the first pane of each terminal.
   Further panes of the same terminal attach plainly: the core refuses a second
   snapshot on a slot it already streams.
2. **The xterm is reset first.** The client writes RIS (`ESC c`) to the pane
   just before the slot's held bytes, so the reset is in order with the
   snapshot and with output already queued. In xterm.js RIS clears both
   buffers and the scrollback; the snapshot then draws history, screen, cursor
   and modes as for a new xterm.
3. **Re-attaches run one at a time.** Each snapshot is queued whole on the core
   (up to 4 MiB) and a client may have 8 MiB queued: several at once could drop
   the connection again, in a loop. The next re-attach is sent when the
   previous one is answered; its response sits behind its snapshot in the same
   queue. A chain that outlives its socket stops.
4. **No protocol change.** `snapshot` is already a parameter of
   `terminal.attach` in protocol 1, so an older core on a server serves it.

A byte-offset replay (a ring per terminal, `since: <bytes>`) was rejected for
now: it changes the protocol, costs memory against the per-terminal budget
(specs/10 P9), and still needs a snapshot once the ring has overflowed.

## Consequences

- No gap after a reconnect, for core tabs and for the local core alike.
- The xterm's history beyond what the core keeps (5,000 rows, at most 4 MiB)
  is lost on a reconnect.
- A reconnect while a full-screen app (vim) is open shows its screen; the main
  history comes back only with a later snapshot.
- A second pane of one terminal (a pooled xterm rebuilt by HMR) gets output
  from the re-attach on, with no reset.
- Byte-offset replay remains the upgrade if lost scrollback draws complaints.
