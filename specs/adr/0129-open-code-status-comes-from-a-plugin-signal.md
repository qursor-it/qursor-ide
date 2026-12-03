# ADR-0129 — OpenCode session status comes from a plugin signal

## Context

[ADR-0015](0015-session-status-from-the-terminal-title.md) derives a session's
dot from the terminal title. Codex extended that with a title dialect of its own
(ADR-0062). OpenCode has neither: it is not a CLI whose title Qursor controls or
recognises, so `TerminalStatus` starts at `Unknown` for an OpenCode PTY and no
event ever moves it. The dot is honest, but it is also the only state an
OpenCode session has.

OpenCode already loads a per-terminal plugin for session adoption
([ADR-0122](0122-opencode-session-metadata-is-read-only.md)), and that plugin
receives the server's event stream. OpenCode 1.x and 2.x expose the same
information through different plugin APIs: 1.x is a function export with an
`event` hook and `properties`; 2.x is a default `{ id, setup }` export with
`ctx.event.subscribe()` and `data`.

## Decision

The per-terminal plugin writes a status file beside its adoption signal. The
core reads that file in the PTY flusher that already wakes for the terminal and
passes it through the same `set_status` path as a title: `working` and
`waiting_input`; a missing or unrecognised value leaves the previous state
alone. Nothing in OpenCode's store is written (ADR-0122 still holds).

Two adapters share that signal contract:

- **1.x** (`opencode-session.mjs`): the `event` hook maps
  `session.status` `busy`/`retry` to `working`, `idle` to `waiting_input`, and
  treats `session.idle`, `session.error` and permission prompts as
  `waiting_input` (a reply goes back to `working`).
- **2.x** (`opencode-session-v2.mjs`): `setup(ctx)` subscribes with
  `ctx.event.subscribe()` and maps `session.execution.started` to `working` and
  `succeeded`/`failed`/`interrupted`/`session.idle`/errors/permission prompts
  to `waiting_input`; `session.status` is accepted too, should it start being
  published.

The adapter is chosen by `opencode --version` major, and both files are written
when the signal folder is prepared. `supports_version` still accepts only 1.x:
the 2.x adapter is ready, but its SQLite store and resume arguments have not
been verified, so a 2.x spawn remains refused and the 2.x file is dormant.

A resumed session has no id to adopt, but it still gets a status file and the
plugin receives its id through `QURSOR_OPENCODE_STATUS_SESSION`.

## Consequences

OpenCode sessions now show `Working`, `Needs you` and `Stopped` instead of a
permanent hollow ring. The first state still arrives only when the plugin
reports it; before that, and if the plugin cannot load, the dot stays `unknown`,
which is the honest fallback and never a green default.

Status is now part of the attention rule and the quit guard for OpenCode: a
working OpenCode session counts as working, and `working → waiting_input` can
raise a notification.

The event names are OpenCode's, not a contract we control. If a release renames
them the status file simply stops being written and the dot degrades to
`unknown`; it cannot report a state OpenCode did not say. The 2.x adapter is
written against its published plugin API and has not been exercised by a 2.x
CLI on this machine; enabling 2.x requires checking both the adapter and the
rest of the integration.
