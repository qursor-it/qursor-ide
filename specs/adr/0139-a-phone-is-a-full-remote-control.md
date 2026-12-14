# ADR-0139 — A phone is a full remote control

**Status.** Accepted (2026-12-09). The owner decided: full control as Orca's
phone, the name, the default preset, the biometric check at opening, no check on
a "Yes", files and git in v2, teammates on the owner's hosts. The other values
are the defaults of the independent proposals in
`docs/research/remote-runtime/21` and an independent review; the owner may change
them before they are built. Replaces the "phone is a pager" draft of doc 19.
Follows ADR-0131 and ADR-0132.

## Context

The owner wants a phone app that does what Orca's phone does, typing into a
terminal included, not a pager that only reads and answers yes or no. A phone
that can type is a shell as the host's user. The human must still decide every
irreversible action (`AGENTS.md`, "Project overview"), and Locus must not
collect or broker credentials.

## Decision

1. **The phone app is Locus Mobile.** It talks only to a host's core (ADR-0131), never
   to the desktop app and never to an agent directly.
2. **Scopes, chosen on the desktop at pairing**: `read`, `answer`, `input`,
   `lifecycle`, `device-self`. Presets "Watch and answer" and **"Full control"
   (the default)**. Each host has a cap set at the desk; a production-coloured
   server (ADR-0108) is capped at `answer` until the human raises it. Only the
   `input` line is a security boundary; the others limit mistakes.
3. **A dispatcher of its own serves the phone** and refuses every method it does
   not name. Never from a phone: the vault and usage keys, server, tunnel, SFTP
   and host administration, core administration, the IDE bridge, lending a
   terminal to an agent, policies and the delegation switch, pairing or revoking
   another device, and "Yes, and don't ask again" (a desk choice).
4. **Typing** goes through the human's write path, so agents back off as from the
   desk (ADR-0109, ADR-0112). Line mode (the default) and live mode, a key row,
   a 64 KiB paste cap. No lock against the desktop; both sides show "typing on…".
   The desktop sets the terminal size; "Fit to phone" only while the phone holds
   the input lease and is in the foreground.
5. **Biometric check when Locus Mobile opens.** It unlocks the device's connection key
   for the session (see ADR-0141 §2), so reconnecting after a network change asks
   nothing. The **input lease** is opened by the host against a challenge it
   issues, signed with the per-use key after the same check, and the host
   enforces it: 10 minutes, extended by activity, 60 at most, closed when the
   phone disconnects for more than 60 s. At the cap Locus Mobile asks for the check
   again; nothing typed is lost. A "Yes" or "No" to an agent needs no check.
6. **Signed confirmations** for ending a session and killing a shell, and for
   "Run" on a server whose command policy is `confirm`. The core issues a
   one-time nonce with its own summary (`confirm.prepare`); the phone shows the
   summary and signs it after a biometric check; the core refuses the method
   without it. Typed commands are not confirmed, as at the desk.
7. **An append-only audit log** per host: device, method, time, result; never the
   bytes typed, shown on the desk in **Phones…**. Idle expiry: 14 days for a
   device that can type, 30 for one that cannot. Revoke on a host's desktop,
   from the phone itself, or over SSH. **Revoke everywhere** sends the revocation
   to every host the desktop can reach now and keeps it pending, and shown, for
   the others until each one is reached. Rate limits per device on input and on
   requests.
8. **Files and git are v2.** v1 has no file or git method; the human can still
   type git commands in a terminal, as at the desk.
9. **Teammates' phones** may pair to the owner's hosts. Each device has its own
   key, scopes and audit rows. Only the desktop of that host pairs a phone. The
   warning for a teammate's `input` says that typing runs as the owner's user,
   with the owner's agent logins, git credentials and files.

## Consequences

- A stolen phone that is unlocked and inside a lease is a shell until the lease
  ends or the device is revoked. This is disclosed in the guide.
- Command policy (ADR-0108) governs agents, not the human; a phone is the human.
- Whether git writes are allowed from the phone is decided with v2; `PRODUCT.md`
  changes in the same PR if they are.
