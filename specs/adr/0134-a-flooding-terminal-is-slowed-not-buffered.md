# ADR-0134 — A flooding terminal is slowed, not buffered

**Status.** Accepted (2026-12-07). Decided by an independent review of the
core's data path before the code was written. Closes issue #26.

## Context

Every PTY byte goes through the core's terminal parser (`screen.feed`) before
it is sent to clients, under the screen lock (ADR-0130). A reader thread read
the PTY into a buffer that a flusher drained, and that buffer had no bound. The
parser is slower than a program that writes as fast as it can (`yes`, a noisy
build): about 0.4 MB/s in a debug build, about 3 MB/s in release. So the core's
memory and its output lag grew without limit, whatever clients did: 37 MiB in
3 s of `yes` in a test. The per-client 8 MiB rule (local-core spec §4) was
never reached in time, and `slow_client_closed_over_8mib` failed on slow CPUs.

The core now also runs on servers, where agents will run (ADR-0131,
ADR-0132). One terminal must not be able to exhaust a server's memory.

## Decision

1. **Backpressure, not dropping.** A terminal holds at most 256 KiB
   (`BACKLOG_MAX`, eight flush chunks) of output ahead of its parser. When
   that is full, the reader stops reading the PTY until the flusher takes the
   backlog. The kernel's PTY buffer then fills, and the program blocks in
   `write`, as it does on any terminal that cannot keep up.
2. **No byte is dropped.** Every byte is still parsed and then sent, so a
   snapshot still holds exactly what was sent (ADR-0130).
3. **The cap does not cap throughput.** When the flusher has taken a full
   backlog, it drains again at once instead of waiting out its flush window.
4. **The parser is optimised in dev builds too** (`[profile.dev.package.vt100]
   opt-level = 3`), so the tests and `pnpm dev` see floods as users do.

Dropping output and resyncing clients with a snapshot was rejected: a drop
before the parser makes the screen wrong, and a drop after it saves nothing,
because the parser is the cost.

## Consequences

- A terminal costs at most about 256 KiB of backlog plus its screen, whatever
  its program writes.
- A flooding program runs at the speed the core can parse. Input still works,
  through its own thread, so Ctrl+C stops it.
- The per-client rules in the local-core spec §4 (resync past 4 MiB, close
  past 8 MiB) are unchanged.
- A program that floods with its PTY set non-blocking gets `EAGAIN` instead of
  blocking, as on any terminal.
