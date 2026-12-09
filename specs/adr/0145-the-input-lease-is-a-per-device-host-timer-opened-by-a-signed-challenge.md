# ADR-0145 — The input lease is a per-device host timer opened by a signed challenge

**Status.** Accepted (2026-12-09). Implements ADR-0139 §5.

## Context

ADR-0139 §5 says a phone types only under an input lease the host issues
against a challenge signed with the per-use key: 10 minutes, extended by
activity, 60 at most, closed after 60 s disconnected. It leaves the wire, what
counts as activity, where the lease lives, what the desktop is told and how
Send treats several lines.

## Decision

1. **Two methods, under `input`.** `lease.challenge` answers `{nonce}`: 32
   random bytes, one per connection, a newer one replacing the older, valid
   60 s (room for a biometric prompt). `lease.open {sig}` takes the per-use
   key's signature over `proof::message(Lease, handshake hash, [nonce])` and
   answers `{until, cap}` in unix ms. The nonce is spent whatever the result.
   Opening again starts a new hour: that is the renewal at the cap.
2. **The lease is the host's, per device.** It lives beside the device's rate
   bucket, not on the connection, so a reconnect under 60 s keeps it; the
   device's last connection ending starts the 60 s. A revoke, new scopes, a
   new cap, a self-revoke and a closed listener end it.
3. **Only an accepted input frame is activity**, and only input frames are
   taken from a phone. The desktop sets the size, so a phone's resize is
   dropped. An input frame is dropped, never audited (no keystroke is logged),
   when it is over 64 KiB, when the device has no `input` or no lease, when
   its slot is not attached on that connection, or past 60 frames a second
   (bursts of 120: a held key repeats about 30 times a second). Input has its
   own bucket so typing does not spend the 20 calls a second.
4. **A dropped frame for want of a lease tells the phone**: a `leaseEnded`
   event to that connection only. The phone gives back the last line it sent
   and asks to unlock again; nothing typed is lost silently.
5. **The desktop is told who types**: `phoneTyping {deviceId, deviceName,
   terminalId}` to every desktop, at most every 2 s per phone and terminal.
   The desktop clears "Typing on {device}" 5 s after the last one, so there is
   no clear event and no host timer.
6. **Send is decided on the phone.** It reads the terminal's bracketed-paste
   mode from its own xterm, which the snapshot restores: with it, Send wraps
   the text in the paste markers; without it, several lines ask "Run N lines?"
   first. A Send over 64 KiB is refused there too.
7. **"Send anyway" is deferred.** F52 asks to refuse Send when another client
   left text on the prompt line; the core does not know who typed what on a
   line, and guessing would be wrong both ways. It comes with a per-terminal
   "line left open by" mark, set by input not ending in Return and cleared by
   Return, ^C or ^U.

## Consequences

- A phone whose key moves into the Keystore (ADR-0141 §2) changes only its
  signer: the lease proof is one more signature behind the same seam.
- A stolen, unlocked phone inside a lease types until the lease ends or the
  device is revoked (ADR-0139 Consequences); the 60 s away rule means a phone
  that changes network keeps typing, and one put away for a minute does not.
- A phone that types without `input` is told `leaseEnded`, not "forbidden": it
  never offered Type, so this only happens to a phone whose scopes changed.
