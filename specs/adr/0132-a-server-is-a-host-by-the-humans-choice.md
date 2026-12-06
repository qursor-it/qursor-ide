# ADR-0132 — A server is a host by the human's choice

**Status.** Accepted (2026-12-06). Follows ADR-0131. The design was decided by
an independent review of the specs (F45, F49, the local-core spec §5c) before
any code was written.

## Context

ADR-0131 puts `qursor-core` on a Linux server as a service, and the local core
already reaches it: `host.connect {serverId}` logs in with the SSH pool, reads
the service's `core.json`, opens a loopback tunnel and returns a `CoreEndpoint`.
The renderer's `coreClient(serverId)` uses that endpoint. Nothing in the app
let the human use it, and three questions had to be answered first:

1. How does the app know a saved server runs a core?
2. Where do terminals on that core live before projects and sessions can be on
   a host (phase P3)?
3. What does the client do when `host.connect` fails? Today every failure is
   retried with backoff, so a server with no core would get an SSH login every
   two seconds for as long as its tab is open.

## Decision

1. **A flag the human sets, never a probe.** A server has `coreHost`
   (`servers.core_host`, migration 9009; `coreHost` in a `.server` file), set
   in the server form for library logins only. The app never logs in to find
   out whether a core runs: F45 logs in only when the human opens a tab, and a
   probe of every saved server (production included) could raise host-key and
   password prompts nobody asked for. The first core tab is the check; a server
   with no core says so, with the installer to run.
2. **Core tabs live in Server mode until P3.** A host's row opens a tab whose
   shell runs on its core (`ServerTab.via = 'core'`); the row's menu still
   offers a plain SSH tab, which is how the core is installed or repaired. tmux
   is turned off for a host: its core already keeps the shells.
3. **Endpoint errors no retry changes stop the retries.** `NotFound` (no core),
   `HostKey` (a key the human has not trusted), `Unauthenticated` (a refused
   login), `InvalidInput` and `Conflict` (another protocol) put the client in
   `failed`. A dropped connection still retries with backoff. Reconnect makes a
   new client.

## Consequences

- One new column, additive as every migration since 9000 must be.
- Agents are not offered on core tabs yet: lending a terminal to an agent
  (F46) works on the local core's terminals, and agents on a host come with
  sessions on a host (P3).
- A core tab closed while its host is unreachable leaves its shell running on
  the server. A host-wide list of shells, to end one later, is left for P3.
- The status of a host is read without connecting (`peekCoreClient`), so a tab
  restored after a restart does not log in until the human presses Reconnect.
