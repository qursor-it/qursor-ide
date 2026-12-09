# 21 — The phone as a full remote control (2026-12-09)

**Status: proposal, not decided.** The owner decided that the phone does what
Orca's phone does, terminal input included (not the pager of
[18](18-phone-app-proposal.md) and [19](19-phone-app-orca-style.md)). An
independent agent designed how, from Orca's phone method table and Qursor's
core. It assumed a PWA; [22](22-phone-android-stack.md) replaces the client with
an Android app, and the notes at the end say what changes.

## Orca's capabilities against Qursor

- **Offered, already in the core:** terminals (attach with snapshot, Input and
  Resize frames, list, kill), `session.start`, projects, answers
  (`agentTerminal.answer`, `delegations.resolve`).
- **Offered, to add:** phone listener, pairing, scopes, revoke; `session.list`;
  input lease; who typed and a typing event; who sets the terminal size;
  scrollback; `AgentRequest` records; push; files over the core; git over the
  core (moved from the app into a shared crate); `worktree.add`.
- **Not offered:** provider accounts and trackers (credentials); the Agent SDK
  chat; bots, MCP servers, connectors; browser panes; settings, rules, policies
  and the delegation switch (desk verbs); updater and host administration;
  synced quick commands (phone-local snippets instead); forge reviews at first.
- Typing from a phone goes through the human's `write` path, so agents back off
  from it as from the desk (ADR-0109, ADR-0112).

## Scopes and allowlist

A dispatcher of its own refuses any method not named.

| Scope | Methods |
|---|---|
| read | sessions, terminals (output), projects, scrollback, requests, delegations, attention since, usage; events |
| answer | `request.answer` (Yes / No only), `agentTerminal.answer` Refuse / Run, `delegations.resolve` |
| input (live lease) | Input frames, `terminal.send` (line mode), display mode, an edited command |
| lifecycle | start, spawn (no delegation fields), resume, shells, kill (confirmed) |
| files | list, read, stat, search; writes if enabled (remove and overwrite confirmed) |
| git | status, diff, log; writes if enabled (push, discard, reset, delete branch, drop stash, amend of pushed, remove worktree confirmed) |
| device-self | self info, revoke self, push subscription, `confirm.prepare` |

Never from a phone: `vault.*`, `usage.setGoKey`, `server.*`, `tunnel.*`,
`host.connect`, `sftp.*`, `core.*` administration, `ide.*`, lending a terminal to
an agent, policies, the delegation switch, pairing or revoking others, "Yes, and
don't ask again". No force-push from desk or phone.

Scopes are chosen at pairing on the desktop, presets "Watch and answer" and "Full
control" (recommended default, as the owner asked for Orca's reach). Each host
has a cap set at the desk; production-coloured servers (ADR-0108) start at
"answer". Beyond "can type or not", scopes are not a security boundary.

## Typing

- **Line mode** (default): a composer under the terminal; Send = paste + Enter,
  refused if another client left characters on the prompt line ("Send anyway").
- **Live mode**: every key goes to the terminal through a hidden input with
  autocorrect off; xterm only displays.
- **Key row**: Esc, Tab, Shift-Tab, sticky Ctrl and Alt, arrows, PgUp/PgDn,
  Home/End, ^C, ^D, F1-F12, snippets.
- **Paste**: over 64 KiB refused; several lines into a program without bracketed
  paste asks "Run N lines?".
- **No lock** with the desktop; a "typing on…" notice on both sides.
- **Size**: the desktop sets it; "Fit to phone" only with a lease, in the
  foreground, and the desktop's size comes back after.
- **Menu lock**: while a parsed agent menu is open, the phone answers through the
  card, so "don't ask again" stays a desk choice (a guard against slips, not a
  control).

## Confirmations

Ending a session, killing a shell, removing or overwriting a file, the git
writes listed above, and "Run" on a `confirm` server. The core issues a one-time
nonce with its own summary; the human confirms with a biometric check that signs
it; the core refuses the method without it. Typed commands are not confirmed,
as at the desk.

## Security

- A stolen unlocked phone with input is a shell as the host's user: all the
  user's files, provider credential files through a terminal, git push with the
  host's credentials.
- Mitigations: an **input lease** opened with a biometric check (10 minutes,
  extended by activity, at most 60, ends after 60 s in the background); idle
  expiry 14 days if it can type, 30 if watch-only; revoke on every host, from the
  phone itself, or over SSH; an append-only **audit log** with no input bytes; a
  desktop badge when a phone types; a per-host cap; rate limits.
- To disclose: input is a shell; scopes other than input are not a boundary;
  typed commands are not confirmed; command policy governs agents, not the human;
  revocation on offline hosts is delayed.

## Plan (with a PWA client)

M0 ADRs and spec (1-2); M1 pairing, scopes, allowlist, audit (9-13); M2 client,
sessions, read-only terminal (6-9); M3 agent requests (8-12); M4 lease and
typing (8-12); M5 confirmations and session lifecycle (4-6); M6 push (3-6); M7
files over the core, superseding ADR-0138 §3 (6-10); M8 git over the core
(10-16); M9 relay (5-8); M10 QA (3-5). v1 (M0-M6) about 39-60 gp; all about
63-97 gp.

## What changes with the Android app of [22](22-phone-android-stack.md)

- The passkey becomes a non-exportable Android Keystore key bound to the
  biometric check; it signs the Noise handshake, the input lease and each
  confirmation.
- The fixed PWA origin disappears from the trust boundary: the app is an APK the
  owner signs.
- Web Push becomes FCM data messages, encrypted to the device.

## Owner questions

1. Does a "Yes" on an agent's menu need the biometric check?
2. Lease defaults and the 14-day expiry: acceptable?
3. Default preset: Full control or Watch and answer?
4. Production servers capped at "answer" by default?
5. "Yes, and don't ask again" desk-only, with the menu lock?
6. Files and git in v1, or v2?
7. Git push from the phone, behind a confirmation?
8. Desktop notice by default when a phone types?
9. "Fit to phone" while a desktop is attached?
10. May M0 fix `PRODUCT.md`, which still says git is read-only?
11. Later, a read-only chat view from transcripts?
12. The desktop's local core as a phone target later?
