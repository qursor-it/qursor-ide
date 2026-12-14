# ADR-0147 — A client that falls behind is caught up, not closed

**Status.** Accepted (2026-12-09); thresholds and §5–§6 revised the same day
after review, before any release. Decided by an independent agent after the
Locus Mobile performance tests. Revisits the local-core design's choice 3 ("no resync
at 4 MiB"); ADR-0134's note that the per-client rules are unchanged no longer
holds.

## Context

The core closes a client whose queue passes 8 MiB. On loopback that almost
never happens. A phone on a slow network does: in the performance test
`a_phone_on_a_slow_network_during_a_flood` (1 MiB/s link, a terminal writing
20 MiB) the phone is closed, reconnects, and is closed again for as long as the
flood lasts. Every close costs a Noise handshake, a signed sign-in and a fresh
snapshot, and the person sees "reconnecting". What a slow client needs is the
screen as it is now, not every byte in between.

## Decision

1. Past 6 MiB queued, the core stops sending a slot's live output to a client
   that can be caught up, and marks the slot behind. Output for a slot already
   behind is dropped.
2. Once the queue drains under 1 MiB, the core sends each behind slot a fresh
   snapshot (`SnapshotBegin`, `SnapshotData`, `SnapshotEnd`), taken under the
   screen lock as an attach's is, so the live output that follows continues it.
   The gap between the marks holds a whole snapshot (at most 4 MiB), so a
   catch-up never puts the client behind again on its own.
3. 8 MiB stays the backstop: a client that still passes it is closed.
4. A desktop client opts in with the hello capability `catchUp`; a client that
   does not is closed at 8 MiB as before. A phone is always caught up.
5. A client that gets a `SnapshotBegin` on a slot it already streams resets that
   terminal's screen first (`ESC c`), then draws the snapshot. On a slot not
   bound yet, the snapshot replaces what was held for it.
6. A terminal that exits while a slot is behind sends that slot its last screen
   just before the exit event.

## Consequences

- A slow phone keeps its connection through a flood and shows the current
  screen once it catches up; the scrollback between is lost to it, as it is
  after a reconnect.
- Old renderers without `catchUp` keep today's behaviour. Phones have no hello
  to say it; no Locus Mobile build predates this decision.
- Events and replies are never dropped: a client behind still gets them, in
  order.
- The snapshot is drawn on the connection's task under the screen lock, as an
  attach's is: the terminal's flusher waits that long, once per catch-up.
- `specs/03-backend-rust.md` and the local-core design's §4 now describe the
  resync.
