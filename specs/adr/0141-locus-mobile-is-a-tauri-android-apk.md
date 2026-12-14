# ADR-0141 — Locus Mobile is a Tauri 2 Android APK, signed by the owner

**Status.** Accepted (2026-12-09). From the independent proposal in
`docs/research/remote-runtime/22`, with the owner's answers and an independent
review. Follows ADR-0139.

## Context

Locus Mobile is for the owner and their team only, never on a store, Android only for
now. The repo is public. Every option shows xterm in a WebView, so the choice
turns on reuse and on one Noise implementation.

## Decision

1. **Tauri 2 Android in `apps/mobile`.** It reuses `packages/types`,
   `@locus/ui`, xterm and the core WS client; Rust holds the socket and the
   Noise session. A small Kotlin plugin does Keystore signing, the FCM token and
   notifications. Minimum Android 12 (API 31).
2. **Two non-exportable P-256 keys in the Android Keystore**, both needing a
   Class 3 (strong) biometric: a **connection key** usable for a window after the
   check at opening, which signs each handshake; and a **per-use key** that
   needs the check for every signature, which opens the input lease and signs
   confirmations. Enrolling a new fingerprint destroys both keys: Locus Mobile says so
   and the phone pairs again.
3. **Push is FCM**, sent by each core with the owner's Firebase service account,
   kept in that host's vault (sender role only). The payload is encrypted to the
   device (RFC 8291); Google sees token, timing and size, never text. One
   Firebase project for all hosts and devices, so a teammate's phone gets pushes
   from the owner's hosts. Only `firebase-messaging`, with
   auto-init and metrics export off: no analytics. A capture of the app's
   traffic before each release confirms it. Notifications are private on the
   lock screen.
4. **Only the owner builds and signs** the release APK. The keystore and
   `google-services.json` stay out of the repo; the build fails without them.
5. **Distribution**: the signed APK on the public repo's GitHub Releases, under a
   tag prefix of its own (`locus-v*`) and **never marked Latest**, because the
   desktop updater reads `releases/latest/download/latest.json`. The release
   notes give the signing certificate's SHA-256 fingerprint. Phones update with
   Obtainium. No updater in the app. Publishing a release needs the owner's
   approval each time.
6. **No cleartext setting.** Rust holds the socket, so the release APK keeps
   Android's cleartext traffic off.
7. **The Android build is not in the gate** (it needs the SDK); its lint,
   typecheck and tests are.
8. From Orca (MIT, with its notice): only the key-to-escape-sequence encoding and
   the key list.

## Consequences

- Anyone can download the APK; without a QR from a host's desktop it reaches
  nothing.
- The Firebase API key inside the APK is public; it is restricted to the app's
  package and signing certificate and to the Cloud Messaging and Firebase
  Installations APIs.
- Losing the keystore means reinstalling Locus Mobile and pairing every phone again.
- iOS later needs an Apple account, an APNs key in the vault and a Swift twin of
  the plugin.
