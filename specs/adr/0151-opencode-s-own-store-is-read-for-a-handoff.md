# ADR-0151 — OpenCode's own store is read for a handoff

**Status.** Accepted (2026-12-09). Amends ADR-0118 ("transcript reading
happens in OpenCode itself") and ADR-0150 §6 (OpenCode a target only), for F53.

## Context

F53 continues a session with another agent from a summary of its transcript.
OpenCode keeps no transcript file: its sessions, messages and parts are rows in
its SQLite store (`<XDG_DATA_HOME>/opencode/opencode.db`), which the core
already opens read-only for the `session` table.

## Decision

1. For a handoff, the core reads OpenCode 1.x's `message` and `part` tables
   read-only, ordered by id. User text that is not `synthetic` or `ignored`, and
   assistant text, become messages; a `tool` part becomes a tool call with its
   output (`completed`) or error (`error`). Reasoning, files, steps, patches,
   snapshots, compaction and subtasks are skipped, as Claude's thinking is.
2. The position a handoff records for OpenCode is the highest part rowid (a
   file's size for Claude and Codex).
3. An OpenCode 2.x store (other tables) is refused as "no transcript", as
   `supports_version` already treats 2.x.
4. Not `opencode export` (it spawns the CLI and its output is not pinned), and
   not OpenCode's HTTP API (Qursor runs the TUI and holds no server handle).

## Consequences

- The schema is taken from OpenCode's v1.2.0 source, not tried against a live
  store; a SQL-built fixture pins it.
- A schema change in a 1.x release shows as a thinner or refused handoff.
