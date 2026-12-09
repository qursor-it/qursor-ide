# 22 — The phone app: a Tauri 2 Android APK (2026-12-09)

**Status: proposal, not decided.** The owner builds APKs for themselves and their
team only, never on a store, and Android only for now. Because the build is
private, the push key belongs to the owner and lives on the owner's servers: no
central push service. An independent agent chose the stack from this repo,
Orca's mobile app (Expo SDK 58, xterm in a WebView, MIT) and the web.

## Stack: Tauri 2 Android in `apps/mobile`

| | Tauri 2 Android | Expo / React Native | Kotlin | PWA in a WebView |
|---|---|---|---|---|
| Reuse | `frames.ts`, most of `client.ts`, `packages/types`, `@factorai/ui`, xterm, Rust | types and pure TS | none | like Tauri, no Rust |
| Terminal | xterm in the WebView | xterm in a WebView (as Orca) | to be written | xterm |
| Noise NK | `snow` in Rust, as the core | a second stack in JS | `noise-java` | TS |
| Push, Keystore | a small Kotlin plugin | mature | native | native anyway |
| Telemetry | none | Expo CLI on by default | none | none |

Chosen: **Tauri 2 Android**. Every option shows xterm in a WebView, so reuse and
one Noise implementation decide.

- **Input** as Orca does: xterm only displays; a house `Input` composer and a
  key row of `IconButton`s send the keys; fix the IME resize. The riskiest UX
  item: M2 tests it first on real keyboards.
- **Transport**: Rust holds the WebSocket and the Noise session and passes
  frames to the WebView; `client.ts` gets one seam (a socket factory).
- **Device key**: a P-256 key in the Android Keystore, non-exportable and bound
  to the biometric check, signs each Noise handshake.
- **Kotlin plugin** (~300 lines): Keystore signing, FCM token, a messaging
  service that decrypts and notifies, deep links to a terminal.
- **Build**: `tauri android build --apk`; signing from a path outside the repo; a
  release build fails without it. The Android build is not in the gate (it needs
  the SDK); lint, typecheck and tests are.
- **Shared Rust**: offer format and handshake in a small crate used by core and app.

## Push: FCM from each core, encrypted to the device

- FCM HTTP v1 data messages, high priority, collapsed per terminal. The payload
  is RFC 8291 ciphertext to a per-device key made at pairing; the app decrypts
  and shows the notification. Google sees token, timing and size, no text.
- Core: `push.fcm.projectId` in config, the service-account JSON in the vault
  (FCM sender role only), ~200 lines of Rust (JWT, token, send), RustCrypto for
  the encryption; device rows gain the FCM token and push keys;
  `phone.setPush` on every connect.
- Only `firebase-messaging`, never analytics; auto-init and metrics export off.
  A capture of the app's traffic before release confirms it.
- Fallback: UnifiedPush/ntfy, same encrypted payload, about 50 lines more.
  Rejected: a permanent foreground service.

## Build and distribution

- One release keystore made and kept by the owner, with an offline backup; never
  in the repo or chat. Losing it means reinstalling and pairing again.
- Own version; `versionCode` derived and always rising.
- Signed APK on the repo's Releases or the owner's server; team phones update
  with Obtainium. No updater in the app.
- In the repo: `apps/mobile`, the Kotlin plugin, build scripts, notices. Outside:
  the keystore, `google-services.json` (injected at build), the service account
  (only in host vaults).
- iOS later: Apple Developer account, ad hoc or TestFlight, an APNs key in the
  vault, a Swift twin of the plugin.

## From Orca (MIT)

The mobile code is not liftable (React Native, imports Orca's shared code). Copy,
with the notice: the key-to-escape-sequence encoding and the key list. Ideas:
input beside a display-only xterm, sticky modifiers, signing that fails closed,
pushes collapsed per terminal.

## Plan

M0 ADRs (1); M1 core pairing and allowlist (8-12); M2 `apps/mobile` with the
keyboard spike first, first APK (9-13); M3 push (4-6); M4 agent requests (8-12);
M5 relay (5-8); M6 QA and guide (3-4). About 38-56 gp, after P5, without the
input lease, confirmations, files and git of [21](21-phone-full-control.md).

## Owner questions

1. Do all team phones have Google Play Services? Is "Google sees timing, never
   text" acceptable? Otherwise UnifiedPush in v1.
2. Is the repo public, and may the APK be downloadable there?
3. One Firebase key on every host, or one host sending for all?
4. Who may build and sign besides the owner?
5. Minimum Android 12 (API 31)?
6. Biometric on every connection, on app open, or before typing?
7. Do teammates pair to the owner's hosts, or only their own?
8. Updates from GitHub Releases or the owner's server?
