# ADR-0140 — A phone reaches a host over Noise NK, paired by a QR code

**Status.** Accepted (2026-12-09). From the independent proposal in
`docs/research/remote-runtime/19` and `22`, and an independent review. Follows
ADR-0139.

## Context

The owner wants reachability as close to Orca's as possible: direct on a LAN or a
Tailscale network first, a relay later. The phone must not need a Qursor account,
no bearer token may exist to steal, and no terminal API is exposed publicly
(ADR-0131 §6).

## Decision

1. **The core has a phone listener**, separate from the desktop protocol, bound
   to loopback by default. The human may choose, on the desk, a bind address on a
   private range (RFC 1918, fd00::/8) or Tailscale's range (100.64.0.0/10,
   fd7a:115c:a1e0::/48), or expose it with `tailscale serve`. The core refuses any
   other address and never opens the listener by itself (ADR-0132).
2. **Noise NK to the host's static key** is mandatory, inside `ws://` or `wss://`.
   The Rust `snow` crate on both sides, in a small crate shared by core and app.
3. **Pairing by a QR code** shown by the desktop: host id, name, host key, a
   ticket used once and valid for 10 minutes, the endpoints. The ticket ends when
   the dialog closes. Redeeming it does not pair yet: the desk shows the device's
   name and key fingerprint and the human allows it.
4. **Each connection is signed** by the device key over the Noise handshake hash.
   The host stores only public keys.
5. **No relay in v1.** A later relay is a splicer the human runs (`qursor-core
   relay`), which stores no credentials and sees no content.

## Consequences

- Without Tailscale the phone reaches a host only on the same private network.
- A revocation reaches a host when the desktop next connects to it (ADR-0139 §7);
  until then a stolen phone inside a lease can still reach that host over
  Tailscale. Revoking the phone in the Tailscale admin closes that path.
