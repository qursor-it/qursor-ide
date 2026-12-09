# 23 — Locus M1: the host core side (2026-12-09)

**Status: plan, by an independent agent that read Orca's host-side mobile code
(MIT) and this repo.** Implements ADR-0139, ADR-0140, ADR-0141 and F52. M1 has
no phone: a Rust test client plays the phone.

## What Orca does (files read on raw.githubusercontent.com)

- Offer `orca://pair?code=<base64url JSON>`, a query parameter because Android
  camera intents keep it (`src/shared/remote-runtime/pairing/pairing.ts`); TTL 10
  minutes (`server/pairing/pairing-offer-expiry.ts`).
- Claim-once tickets, stored as hashes; the credential revision rises and old
  sockets die (`server/pairing/pairing-ticket-exchange.ts`).
- Device rows in a JSON file (`server/pairing/device-entry.ts`); host X25519 key
  in a plain file, never regenerated when unreadable (`e2ee-keypair.ts`).
- A hand-built NK-like channel (`rpc/mobile/e2ee/`); close codes 4001 / 4002 /
  4003; a device proof signs `"orca-device-proof/v1\0" + purpose + "\0" +
  transcriptHash` (`device-key-proof.ts`).
- The routing table is the allowlist (`runtime-rpc-mobile-method-routing.ts`);
  anything else is `method_not_found`.
- Revoke cascades and terminates live sockets (`runtime-rpc-mobile-devices.ts`);
  3 failed unpaired auths in 60 s notify the desktop
  (`unpaired-device-auth-throttle.ts`); ping 10 s, dead at 25 s.
- Listener: loopback, widened to all interfaces at pairing
  (`runtime-rpc-network-exposure.ts`). No desk approval step.

Qursor differs on purpose: standard Noise NK (`snow`), a desk Allow step, no
bearer token, P-256 Keystore keys, scopes and a per-host cap, binds limited to
private and Tailscale ranges. Copied from Orca: purpose strings, one table as the
allowlist, never regenerating an unreadable host key, the query-parameter link,
claim-once tickets.

## Wire

- Listener path `/locus/1`, binary messages only, any `Origin` refused, closed
  until the desk opens it; served only with `--service`.
- `Noise_NK_25519_ChaChaPoly_SHA256`, prologue `"qursor-locus/1\0" + hostId`.
- A logical message is JSON (first byte 0) or a terminal frame (opcodes 1-6, as
  the desktop protocol). It is cut into Noise messages, each `more u8 | bytes`,
  joined under a cap. (The design proposed a JSON-fragment opcode; one generic
  split is less code.)
- First message: `{type:"auth", deviceId, sig}` or `{type:"redeem", ticket,
  deviceName, connKey, useKey, sigConn, sigUse}`. ECDSA P-256 over
  `"qursor-locus-proof/1\0" + purpose + "\0" + handshakeHash`, purposes `auth`,
  `redeem`, `register-use`.
- Close codes: 4001 bad proof, 4002 timeout (10 s), 4003 unknown, revoked or
  expired, 4004 offer invalid or used, 4005 denied at the desk, 4029 throttled.

## Data

Migration `phone_devices` (id, name, role, scopes, conn_key, use_key, paired_at,
last_used_at, revoked_at, revoked_reason) and `phone_audit` (append-only by
trigger; device, method, result; never bytes). Idle expiry checked at auth.
Effective scopes = device scopes AND the host cap, read on every request. The
host static key is `<data_dir>/core/phone-host.key`, mode 0600.

## Methods

Phone: `read` terminal.list / attach / detach, project.list, delegations.list;
`answer` agentTerminal.answer (run or refuse), delegations.resolve; `lifecycle`
session.start, terminal.spawn (no delegation fields), shell.spawn;
`device-self` device.self, device.revokeSelf. Input frames dropped until the
lease exists (M4); resize dropped. Desk: `phone.status`, `phone.listen`,
`phone.offer`, `phone.cancelOffer`, event `phonePairRequest`, `phone.allow`,
`phone.devices`, `phone.revoke` (by id or key fingerprint), `phone.setScopes`,
`phone.setCap`, `phone.audit`.

## Slices

1. `crates/locus-wire`: offer, Noise, proof, codec, scopes.
2. Storage and host key.
3. Listener and auth, `phone.status`, `phone.listen`.
4. Pairing: offer, redeem, Allow / Deny, single use, expiry.
5. Dispatcher: allowlist, scopes, cap, revoke closes sockets, rate limits, audit.

## Choices taken on the design's open points

1. Host key in a 0600 file, not the vault: a locked vault would cut phones off
   when no desktop is connected. Orca does the same.
2. A Tailscale address that does not exist yet at start: retry the bind every
   30 s, within ADR-0140.
3. The production cap is set by the desk (`phone.setCap`); the host's core does
   not know the server's colour.
4. Audit: one `input` row per terminal per connection; retention later.
5. The local desktop core is not a phone target in M1.
6. `qursor-core phone revoke` (revoke over SSH) is a later slice of M1.
7. Builds for musl, Windows and Android are checked when the core first uses
   the crate (slice 3).
