# ADR-0143 — "The desktop" means the app or its windows

**Status.** Accepted (2026-12-09). Decided by an independent agent while
planning the desktop's phone screens. Amends ADR-0142 §2 and §4.

## Context

ADR-0142 lets only a client whose hello says `app` open the phone listener,
make and decide offers, and hear `phonePaired`. On a remote host, though, the
desktop is not an `app` client: the Tauri process connects as `app` only to
the local core, and each window reaches a host's core over its own WebSocket as
`renderer`. Elsewhere the core already counts `app` and `renderer` together as
the desktop. Changing the windows' hello to `app` would break the code that
looks for a window; a second, relayed `app` connection from the Tauri process
to every host would add a socket, a login and a relay, and buy nothing, since
the type is self-declared in either case.

## Decision

1. Where ADR-0142 says `app`, read "the desktop": a client whose hello says
   `app` or `renderer`. The CLI (`cli`) and the agents that script it stay
   outside. This is still friction, not a boundary.
2. The phone methods, all but `phone.status`, are desktop-only; `phonePaired`
   goes to every desktop connection.
3. ADR-0142 §3 is unchanged: only the connection that made an offer, which on a
   remote host is the window's, may allow or cancel it.

## Consequences

- The desktop's phone screens talk to a host's core directly, as every other
  host screen does.
- If a window ever authenticates with a credential the CLI cannot obtain, the
  type becomes a real boundary, and this ADR should be revisited.
