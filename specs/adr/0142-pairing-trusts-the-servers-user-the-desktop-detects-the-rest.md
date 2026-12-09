# ADR-0142 — Pairing trusts the server's user; the desktop detects the rest

**Status.** Accepted (2026-12-09). Decided by an independent agent after a
security review of pairing. Amends ADR-0140 §3. Follows ADR-0131 and ADR-0139.

## Context

A server's core authenticates desktop-protocol clients by the secret in
`core.json`. Coding agents on that server run as the same user and can read it
(ADR-0131). An agent, for example under prompt injection, could make an offer,
redeem it with its own keys and allow it: a network-reachable device that no
human allowed. The same user can also write the core's database, replace the
core binary or edit `~/.ssh/authorized_keys`, so no check inside the core can
stop it.

## Decision

1. **The server's user is the trust boundary.** Pairing does not try to defend
   against a process running as that user.
2. **Friction on the easy path.** `phone.listen`, `phone.offer`,
   `phone.cancelOffer` and `phone.allow` accept only a client whose hello says
   `app`. The type is self-declared: this is friction, not a boundary.
3. **Only the connection that made the offer** may allow or cancel it.
   "The human allows it" (ADR-0140 §3) means: on that connection, and any other
   path is shown to the human.
4. **Every app is told.** A `phonePaired` event (the device, the declared type
   of the client that allowed it, the time) goes to every app connected to the
   host, which shows it with **Revoke**.
5. **The desktop keeps a ledger** of the devices it allowed (host id, device
   id, key fingerprint), in its own app data, which the server cannot write. On
   every connection it compares the host's devices with it; a device it did not
   allow shows as "Paired without this desktop", with Revoke. Reinstalling the
   desktop loses the ledger; **Keep these phones** adopts the current list.
6. Rejected: a desk key in the OS keychain (the core checks it against state the
   agent can write) and a code shown on the phone (the agent is the phone).

## Consequences

- An agent, or anything running as the server's user, can pair a device and use
  it until the human's desktop next connects and shows it. A replaced core
  binary can hide it. Do not run untrusted agents as the core's user; a real
  boundary needs the per-agent sandbox ADR-0131 defers.
- A listener on loopback only exposes nothing; the risk is the listener on a
  private or Tailscale address.
