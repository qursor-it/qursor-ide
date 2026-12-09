# ADR-0146 — Any client of the core may list and revoke phones

**Status.** Accepted (2026-12-09). Decided by an independent agent while
planning F52's revoke from the server's shell. Amends ADR-0143 §2.

## Context

F52 says a lost phone can be revoked from the server's shell, without the
desktop. ADR-0143 §2 makes every phone method but `phone.status` desktop-only,
so a shell command cannot ask a running core to revoke. Writing the database
behind a running core would revoke the row but leave the phone's live
connection open until it next signs in. A command that only works with the core
stopped is no use on a server where the core runs as a service.

## Decision

1. `phone.devices` and `phone.revoke` join `phone.status` as methods any
   authenticated client may call. Pairing (`phone.listen`, offers, decisions)
   stays desktop-only.
2. A revoke from a client that is not the desktop records the reason "revoked
   from the server's shell".
3. `qursor-core phones --data-dir <path> list` and
   `qursor-core phones --data-dir <path> revoke <device-id | SHA256:fingerprint>`:
   - when a core runs, the command reads the core's record (port and secret),
     says hello as `cli`, and calls the methods, so live connections close;
   - when no core runs, it takes the data directory's lock and edits the
     database itself.
4. `list` prints one tab-separated line per phone:
   `id name role fingerprint last-used live|revoked`, the time in RFC 3339.
5. Exit codes: 0 done; 2 bad arguments; 3 a core holds the lock but cannot be
   reached (a stale record, a wrong secret, no answer within 15 s); 4 the
   database is missing or not migrated; 1 anything else.
6. A fingerprint is revoked in one call, so a device paired with the same key
   while the command runs goes too.

## Consequences

- Anyone who can read the core's record can revoke a phone. That person can
  already read the database and the vault key, so this adds no reach.
- An agent that scripts the CLI can revoke phones; it still cannot pair one.
  Any `cli` client's revoke is recorded as from the server's shell.
- While the command holds the lock with no core running, a core that starts
  then exits with code 3 and is retried.
- A core older than this command refuses its calls; the command says to
  restart the core.
