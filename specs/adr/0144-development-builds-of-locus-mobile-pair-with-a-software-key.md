# ADR-0144 — Development builds of Locus Mobile pair with a software key

**Status.** Accepted (2026-12-09). Deviates from ADR-0141 §2 for development
builds only, until the Keystore plugin exists.

## Context

ADR-0141 §2 puts the phone's two P-256 keys in the Android Keystore, bound to a
strong biometric. That needs a Kotlin plugin, which needs a phone to test. The
Rust bridge, the store of paired hosts and the pairing flow can be built and
tested before it, in the Linux window and against a real core, if something
signs in its place.

## Decision

1. **A debug build signs with software keys**: two P-256 keys (connection and
   per use), 32 random bytes each, in the app's data folder (`dev-conn.key`,
   `dev-use.key`), readable by the app's user only. They are made once and kept.
2. **A release build has no signer.** Pairing, signing in and the fingerprint
   fail with "This build cannot pair yet". No release path signs with a key that
   can be copied. The switch is `debug_assertions`, not a setting.
3. **The desk can see it.** The device name a debug build gives ends in
   " (dev key)" (within the 64-character limit), so the human sees it at Allow.
   Each paired host records `keyKind: "software"`; when the Keystore arrives,
   such hosts are marked to pair again.
4. **What the phone keeps**: `hosts.json` in the app's data folder, written by
   Rust only, whole, through a temporary file and a rename. Per host: id, name,
   Noise key, endpoints, device id and name, role, scopes, `pairAgain`,
   `keyKind`. No secret is in it. A host that refuses the phone's key (4001 or
   4003) is marked `pairAgain`, never deleted, and not tried again.

## Consequences

- A debug APK's keys can be copied off a rooted or debuggable phone. Debug APKs
  are for development; teammates get only release builds, which cannot pair
  until the Keystore plugin lands.
- The biometric at opening (F52) is not enforced by a debug build.
- Replacing the signer changes no caller: `locus-client` signs through a trait.
