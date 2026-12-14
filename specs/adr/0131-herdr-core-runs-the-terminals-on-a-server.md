# ADR-0131 — herdr-core runs the terminals on a server

**Status.** Accepted (2026-12-04, by the owner after the remote-runtime
review). Evidence: `docs/research/remote-runtime/` (analysis 01-05, choice in
07, spike results in 15).

## Context

Phase 2 puts `locus-core` on a Linux server so agents outlive the desktop app
(handoff `docs/superpowers/specs/2026-12-04-cloud-core-handoff.md`). ADR-0127
deferred "approach C": a terminal worker that keeps PTYs alive when the core
restarts. On a server that is always on, every core update would otherwise stop
every session (#23). The same work also needs process-group kill on Unix (#12),
a Linux service that outlives logouts (#16), and a screen model that restores
full-screen TUIs (#21).

herdr-core (Apache-2.0, Rust, a static binary for Linux x86_64 and aarch64,
macOS and Windows x64) already does exactly this layer. Holder processes own the
PTYs; the core can crash, restart or update while programs keep running. Its
public API is framed JSON-RPC over a Unix socket or a named pipe, versioned
("generation 1", "the API only grows"), and reachable over SSH stdio
(`herdr-core connect`). It does not do anything else Locus's core does: no hooks,
MCP tools, policies, delegation approval, vault or routines.

A spike (`spikes/herdr-backend/`, herdr-core 0.1.23, an SSH "VPS" user) ran 20
checks with 0 failures. Agents kept running with no client, a reconnect painted
the earlier output in 219 ms (491 ms at 30 ms RTT), a core crash and a planned
restart kept the agent alive (3.2 s and 0.42 s), a kill removed the agent and
its grandchild, and Claude Code's full-screen TUI repainted identically after a
reattach. Echo added about 2 ms above the network round trip.

## Decision

1. On a server, `locus-core` stays the control plane (sessions, hooks, MCP
   tools, policies, delegations, approvals, routines, the database, the app
   protocol) and herdr-core owns processes, PTYs and screens.
2. The app talks only to `locus-core`, locally and remotely, with the existing
   v1 protocol. It never talks to herdr-core.
3. The seam is the one `TerminalManager` already has: a herdr-backed
   implementation of `portable-pty`'s `MasterPty`, `Child` and `ChildKiller`.
   No public "runtime interface" and no new crate. The native backend stays for
   Windows and macOS local use until a spike says otherwise.
4. Locus pins one herdr-core release, checks its SHA-256, ships its licence and
   notices, and uses about ten methods. A Rust integration test (the spike's
   checks) guards the pin.
5. `locus-core` finds its terminals again after a restart through herdr labels
   (`locus.session`, `locus.project`, `locus.kind`, `locus.agent`, `locus.key`,
   `locus.tools`, `locus.ide`, `locus.dir`, `locus.id`); herdr is the source of truth for
   process state.
6. The first transport to a server is an SSH tunnel to `locus-core` on
   loopback. Nothing is exposed publicly.

## Consequences

- Approach C, the Linux part of #16, #12 and #21 are not built in Locus; #23
  shrinks to protocol and database compatibility.
- A new external dependency with one main maintainer and six weeks of public
  history. The exit is to port the holder design into `locus-core`
  (Apache-2.0 allows it), estimated at 15-25 person-days.
- herdr puts its control socket in every terminal's environment
  (`HC_TERMINAL_SOCKET`; it cannot be removed with `env`). Agents run as the same
  user and can already read `core.json`, so the trust boundary is unchanged,
  but it is easier to cross by mistake. Single-user servers accept it; a shared
  or company deployment first needs a per-agent sandbox.
- Two terminal backends exist while Windows stays native.
- After a reboot programs are gone in any design; `locus-core` offers the
  provider's own resume (`claude --resume`) and never reruns a command by itself.
