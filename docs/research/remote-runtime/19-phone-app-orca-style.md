# 19 — A phone app the Orca way (2026-12-09)

**Status: proposal, not decided.** It revises [18](18-phone-app-proposal.md)
after the owner asked for reachability "as similar as possible to Orca". It was
written by an independent agent from a shallow clone of `stablyai/orca` at
`b1b29706` (2026-12-08). The agent read Orca's `LICENSE` (MIT), the mobile
docs, its pairing and E2EE code and its relay and push contracts. The private
`orca-cloud` repository and the relay server source were not read.

## How Orca's phone reaches a host

- **Direct:** `ws://<LAN or Tailscale IP>:6768`, no TLS. Confidentiality comes
  from Orca's own E2EE. Public addresses are refused unless `--allow-public`.
- **Relay:** host and phone both dial out to a director and a regional cell that
  splices frames. It needs an Orca sign-in, and without it pairing is
  "local-only". The phone prefers the relay when one exists.
- **Pairing offer:** `orca://pair?code=<base64url JSON>`, valid 10 minutes for a
  phone. It carries the host's pinned X25519 key, the endpoint, a ticket and an
  optional relay block. Once redeemed, the phone registers its own signing key.
- **E2EE:** X25519, then HKDF-SHA256 over the transcript and both nonces, then
  secretbox or AES-GCM frames with a counter. In effect a hand-built Noise NK.
- **Devices:** one row per device, list and revoke on the host. Relay cleanup is
  queued, so revocation across offline hosts is not immediate.
- **Scope:** the phone allowlist has 264 methods, terminal input included. The
  docs say plainly that pairing is not a sandbox.
- **What the relay sees:** no content; user, profile and organisation ids, IPs,
  timing and sizes. The push gateway holds the APNs and FCM keys and sees
  notification text in plaintext.

## What Qursor copies and where it differs

Copied in design:
- a single-use 10-minute offer with the pinned host key, direct endpoints and an
  optional relay;
- E2EE on every path, LAN included;
- the ticket swapped for the phone's own device key;
- per-device rows, list and revoke on the host, only the host's user pairs;
- loopback bind; direct before relay; a method allowlist.

Not copied:
- the 264-method surface: the phone keeps `read` and `answer`
  ([18](18-phone-app-proposal.md));
- phones delegated through a paired desktop.

Code: both projects are MIT, so copying is legal with the notice kept, but little
is reusable (TypeScript, a home-made handshake with no test vectors). Use
standard **Noise NK** instead: `snow` in the core, and Paseo's TypeScript Noise
(Apache-2.0, with vectors) in the phone.

**The one difference: who runs the relay.**

| Option | What the owner accepts |
|---|---|
| A. Qursor runs a public relay | A hosted service, its cost, on-call duty, abuse handling and a privacy notice |
| B. The human self-hosts `qursor-core relay` behind their own TLS proxy | A public box, a domain and TLS on the user's side; no third party |
| C. Reuse Paseo's relay (Elixir) or Orca's | Paseo's is small but needs Erlang and has one author; Orca's is heavy and built around accounts |
| D. Direct by default, relay optional | What Orca does without sign-in; costs nothing |

Recommended: **D now and B for the relay**. The relay is a small splicer in the
same binary that stores no credentials, so revocation stays on the host and
takes effect at once. A stays possible later as only a URL in the offer.

## Client: still a PWA

A store app needs Apple and Google developer accounts, review, and a push
gateway holding the APNs key and FCM credentials. That key is tied to the
publisher, so Qursor would have to run the gateway. Web Push needs no gateway.

Costs against Orca:
- the direct path is `wss://` through `tailscale serve` or a TLS proxy, not raw
  `ws://IP`;
- iOS needs "Add to Home Screen" before push;
- one app for many hosts needs one fixed static origin, which is then inside the
  phone's trust boundary;
- each host has its own VAPID key but one subscription per service worker; the
  proposed fix (not checked) is that the phone makes the key and gives it to
  each host.

## Security

- E2EE is mandatory: Noise NK to the host key pinned by the QR. TLS sits under it.
- QR: `{v, hostId, hostName, hostKey, ticket (single use, 10 min), endpoints,
  relay?}` in the URL fragment of the PWA origin.
- The phone registers a non-extractable WebCrypto key and signs each connection
  over the Noise handshake hash. The host stores only the public key: no bearer
  token exists to steal.
- Grants `read` and `answer`, 30-day idle expiry; never `input`, `shell`,
  `vault.*`, `host.*`, pairing or "don't ask again".
- One phone dispatcher, on its own loopback listener, serves direct and relayed
  sessions. The desktop protocol is untouched.
- A stolen unlocked phone can read and answer a pending yes/no until revoked.
- A relay operator learns route hashes, IPs, timing, sizes and phone counts;
  never content, keys or grants.

## Plan

| Slice | Content | gp |
|---|---|---|
| M0 | ADRs; spec F52; `PRODUCT.md` "Where it runs" | 1 |
| M1 | Noise NK listener; offer, QR, ticket; device keys; allowlist; list and revoke; desktop "Pair a phone…" | 8-12 |
| M2 | PWA at a fixed origin; Noise client; several hosts; sessions; read-only terminal | 6-9 |
| M3 | `AgentRequest` records; menu parser in Rust; `request.answer` with recheck | 8-12 |
| M4 | Web Push with the shared-key scheme and a generic-content switch | 3-6 |
| M5 | `qursor-core relay`; outbound dial; relay in the offer; self-hosting guide | 5-8 |
| M6 | QA on real phones, real VPS, real Claude; guide page | 3-4 |

About 34-52 gp, after P5. M3 can go first: it helps the desktop too.

Draft ADRs: 0139 a phone is a pager; 0140 a phone reaches a host as Orca's
does; 0141 the phone channel is Noise NK on its own loopback listener; 0142 a
phone pairs once, then signs in with its own key; 0143 a relay is a splicer the
human runs; 0144 an agent's request is a record answered with a keystroke; 0145
notifications are Web Push sent by the core; 0146 the app is a PWA from one
fixed origin.

## Not checked

`tailscale serve` with WebSockets; Chrome's Local Network Access rules for a
public origin opening `wss://` to a tailnet address; the shared-VAPID scheme on
real devices; real iOS push; relay costs.
