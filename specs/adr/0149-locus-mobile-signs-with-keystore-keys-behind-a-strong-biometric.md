# ADR-0149 — Locus Mobile signs with Keystore keys behind a strong biometric

**Status.** Accepted (2026-12-09). Implements ADR-0141 §2. Supersedes ADR-0144
§1-2 on Android: an Android build, debug or release, has no software key.

## Context

ADR-0141 §2 puts the phone's two P-256 keys in the Android Keystore, bound to a
strong biometric. ADR-0144 let development builds sign with software keys until
a Kotlin plugin existed. This environment has no phone and no emulator, so the
plugin is built (the APK compiles it) but its first run is on the owner's
phone.

## Decision

1. **A Kotlin plugin in the app module** (`KeystorePlugin`, no new crate or
   Gradle module, nothing new in the tree: the framework `BiometricPrompt`,
   Android 12+). Rust calls it (`unlock`, `sign`); the WebView cannot.
2. **Two keys** in `AndroidKeyStore`, `locus-conn-1` and `locus-use-1`: P-256,
   SHA-256, user authentication with `AUTH_BIOMETRIC_STRONG` only, invalidated
   when a biometric is enrolled, in StrongBox when the phone has one. The
   connection key opens for 3600 s after a check (the lease's 60-minute cap,
   ADR-0145); the per-use key asks at every signature (a `CryptoObject`).
3. **When the biometric is asked.** Opening Locus Mobile asks once (`locus_unlock`),
   which also opens the connection key's hour, so signing in and reconnecting
   ask nothing more within it. Pairing asks once (the per-use signature, inside
   the host's 20 s). Opening the input lease and every signed confirmation
   (ADR-0148) ask. Yes and No never sign, so never ask. Hidden for more than 5
   minutes, or when the connection key's hour ends (`locus://locked`), Locus Mobile
   asks again before it shows anything, and Rust drops the keys until it
   passes (`locus_lock`), so nothing signs meanwhile. The screen stack is kept;
   its screens mount again, so a Pair that was waiting gives its code up.
4. **Failures.** Cancel: the action is not done. Too many tries: the phone's
   PIN unlocks the biometric again, then Locus Mobile can ask. No strong biometric enrolled:
   Locus Mobile says to enrol one and cannot sign. Keys invalidated (a new fingerprint
   or face): both are deleted, and every host is marked "Pair again". Keys made
   new at an unlock: the same, since no host knows them.
5. **The switch is the platform.** Android always uses the Keystore, so the
   first debug APK on a phone runs the code a release ships. A host paired with
   a software key (`keyKind: "software"`) is marked "Pair again" and the key
   files are deleted. Off Android, a debug build (the Linux window, the tests)
   keeps ADR-0144's software keys; another release build has no signer.
6. **Encodings.** The Keystore gives an SPKI public key and an ASN.1 DER
   signature over the proof message (SHA256withECDSA); Rust turns them into the
   SEC1 point and the 64-byte `r‖s` the host verifies, unchanged.

## Consequences

- No Android software-key fallback: a broken plugin blocks every on-phone use
  until it is fixed. The first device run is the first real test of the Kotlin.
- A phone without a Class 3 biometric cannot use Locus Mobile.
- Enrolling a fingerprint means pairing every host again, by design.
- The 3600 s window and the 5-minute relock are defaults the owner may change.
- Not verified on a device: that the opening check opens the hour of keys made
  just after it, and that the Android WebView sends `visibilitychange` when the
  app goes to the background.
