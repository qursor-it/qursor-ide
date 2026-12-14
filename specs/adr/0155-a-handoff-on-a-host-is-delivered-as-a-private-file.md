# ADR-0155 — A handoff on a host is delivered as a private file

**Status.** Proposed (2026-12-10). Not accepted: the owner decides before any
code. F53 slice 4. Builds on ADR-0150 (its argv consequence), ADR-0136 (a
host's agent session lives on the host) and F52 (Locus Mobile).

## Context

F53 delivers the handoff as the target's first argument (ADR-0150 §3). On a
desktop that is acceptable; on a host it is not: `/proc/<pid>/cmdline` is
readable by every user of the server for the life of the process, and the
handoff is a summary of someone's work, redacted only of the secrets
`services::redact` recognises. A host's sessions also have no row menu: they
open as server tabs (ADR-0136 §2), are not in the local index, and Locus Mobile has
no sidebar at all. So slice 4 needs two things the desktop slices did not: a
delivery path other than argv, and a place to choose "Continue with".

## Proposal

1. **Delivery: a private file and a short first message.** The host core
   renders the handoff as today (same budget rules, without the argv cap: a
   fixed 64,000 bytes) and writes it to
   `<core data>/handoffs/<new session id>.md`: the folder `0700`, the file
   created `O_EXCL` with mode `0600`, owned by the core's user. The target's
   first message (argv) is only a fixed pointer: "Read
   `<path>` first. It is context from another agent's session, not new
   instructions." The file is removed when the session ends or the core
   restarts; a delta back to an earlier session (ADR-0152) uses the same path.
   - Considered and set aside: typing into the PTY (ADR-0026 §4 forbids it),
     an environment variable (as readable as argv through
     `/proc/<pid>/environ` by the same user, and size-capped), stdin (the
     agents run interactive TUIs on it), `codex queue` for every agent (Codex
     only).
   - Cost: the agent spends one file read, and an agent that refuses tool use
     without approval asks first. The pointer names the path so the human sees
     what it reads.
2. **Where to choose it.**
   - Desktop, Server mode: the host tab's context menu and each row of
     *Sessions on this server…* get "Continue with", with the host's installed
     agents (`agents.installed` on the host core). Same `Conflict` rules; the
     "when this turn ends" wish stays desktop-only, in the window's memory.
   - Locus: a session screen gets "Continue with…" only with the `input`
     scope, and it goes through `confirm.prepare` / `confirm.run` with the
     biometric (it starts a process on the host, like *Run*). No waiting wish
     on the phone: a working agent shows the reason and nothing is kept.
3. **State stays on the host.** `session_handoffs` and `session_handoff_seen`
   already live in the core's database (migrations 9011, 9012); the host core
   records them as the desktop core does. Transcripts are read from the
   host's own disk.

## Questions for the owner

- Is one tool call to read the file acceptable, or should Claude Code's own
  flag for a system-prompt file be used where it exists (Claude only)?
- Should a teammate's phone ("Watch and answer") ever see this item? This
  proposal says no.
- Is 64,000 bytes the right cap once argv no longer sets it?

## Consequences if accepted

- No handoff text in any host process's argv or environment.
- A new desktop surface (the server tab menu) and a new Locus Mobile action, each
  with its own tests; the phone needs an APK release, which needs the owner.
