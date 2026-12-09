# 18 — A phone app: proposal (2026-12-09)

**Status: proposal, not decided.** Written by an independent agent from the
research in this folder, the ADRs and the core's code, with no hypothesis given
to it. The owner decides; the ADRs below are drafts of titles only.

## 1. What the phone is for

A **pager**: it serves *supervise* (which session wants me) and *decide* (yes
or no to a request the agent already made). Review and rules stay at the desk.

It never: holds or sees provider credentials or the core secret; calls
`vault.*`, `host.*`, `server.*`, `terminal.spawn`, `shell.*`; mints pairings;
answers "Yes, and don't ask again"; ends, kills or restarts a session; answers
a prompt Qursor did not recognise (ADR-0091).

Why build it: "no mobile" is Qursor's main gap ([06](06-competitive-landscape.md));
since ADR-0131/0136 sessions run on a host while the laptop is closed, and
nothing says when one is stuck on a permission prompt. Why narrow: phone
approvals alone are crowded ([06a](06a-landscape-evidence.md)); Qursor's edge is
multi-provider, self-hosted, no telemetry.

## 2. Scope of v1

In: paired hosts and their agent sessions with status; a "wants you" list; a
read-only live terminal (snapshot, ADR-0133, plus stream); answers to Claude's
permission menu (Yes / No), ADR-0110 confirmations (Run / Refuse) and ADR-0119
delegations; push notifications.

Out: free text into a terminal; start, resume, end; files, git, diffs, search;
settings and rules; shells, SSH, vault; a relay; a store app; the local
desktop core on macOS and Linux (it dies with the app, issue #16).

Later, own decision: Interrupt (Esc / Ctrl-C) behind a confirmation.

## 3. Client: a PWA served by the host's core

A small Vite + React app (`apps/phone`), built to static files and embedded in
`qursor-core`. Reuses `packages/types`, `lib/core/frames.ts`, the core client
(its only Tauri call is `attention_show`), `@xterm/xterm`, `@factorai/ui`.

The deciding reason is push. A store app needs APNs/FCM keys, so someone runs a
push gateway (Orca's `cloud/apps/push`); Qursor runs no service. Web Push lets
the core send with its own VAPID keys, encrypted to the phone (RFC 8291).
Checked by the agent: iOS Web Push for Home Screen apps since 16.4; Tauri 2 has
no first-party mobile push. Cost: "Add to Home Screen", no iOS background work.

## 4. Reachability: the human's own network

The core keeps binding `127.0.0.1` only. The human runs `tailscale serve` (never
`funnel`) or their own VPN plus a TLS proxy (ADR-0132: reachable only by the
human's choice). No relay: it is a service with an operator. If ever needed, it
must be self-hostable, end-to-end encrypted, and its own ADR.

## 5. Security

- **A separate loopback listener** for the phone, with only an allowlist of
  methods. Today one secret unlocks every method; the desktop's secret and port
  do not change.
- **Pairing** from the desktop ("Pair a phone…" on a host): single-use code,
  10 minutes, QR of `https://<host>.ts.net/#pair=<code>` (fragment, so never in
  logs). Only the desktop mints codes.
- **Tokens** per device, stored as a hash, scopes `read` and `answer`, 30-day
  idle expiry. Never an `input` or `shell` scope.
- **Lost phone**: Revoke in "Paired phones" closes its sockets and push at
  once; `qursor-core phone revoke --all` over SSH; removing it from the tailnet.
  Until revoked, a thief can read output and answer a pending yes/no.
- **Audit**: pairings, revocations and answers in the core log; never terminal
  bytes or tokens.
- No E2EE in v1 (TLS ends on the host, inside WireGuard); mandatory with a relay.

## 6. Approvals: a record in the core, answered with a keystroke

Claude's hooks (`PermissionRequest`, `Elicitation`, `Notification`,
`AskUserQuestion`) already reach the core and only observe. The core turns them
into an `AgentRequest` record (`id`, `terminalId`, `sessionId`, `kind`, `tool`,
`summary`, `options`, `status`), with options parsed from the core's own screen
(the desktop's `permissionPrompt.ts`, ported to Rust). `request.answer` checks
the screen still shows that menu, then writes one keystroke; otherwise
"answered elsewhere". First answer wins; the terminal stays the truth; open
records expire on a core restart. Other agents get a record with no options:
"answer at your desk".

Rejected: answering through a blocking hook response. It freezes the TUI and
creates an answer the terminal never shows.

Bonus: the desktop gets the "needs permission" vs "finished" split that
ADR-0081 deferred.

## 7. Push: in v1, encrypted Web Push sent by the core

VAPID keys made on the host; a push when attention fires and no desktop is
focused; collapsed per terminal and rate-limited. Content: project name and the
kind of wait, or only "A session wants you" with a per-device switch; never
terminal content. Off until the human taps "Notify me". To disclose: the host
calls the browser vendor's push service, which sees ciphertext and timing.

## 8. Plan

| Slice | Content | gp |
|---|---|---|
| M0 | ADRs; spec F52 "A phone"; `PRODUCT.md` "Where it runs" | 1 |
| M1 | Phone listener with allowlist; devices table; pair, list, revoke; desktop "Pair a phone…" and "Paired phones" | 5-8 |
| M2 | `apps/phone` PWA: hosts, sessions, status, read-only terminal | 5-8 |
| M3 | `AgentRequest` records; Rust menu parser; `request.answer` with recheck | 8-12 |
| M4 | Web Push: VAPID, subscriptions, encryption, generic switch | 3-6 |
| M5 | QA on real phones against a real VPS with real Claude; guide page | 2-3 |

About 24-38 gp, after the MVP's P5. M3 helps the desktop too, so it can go first.

Draft ADRs: 0139 a phone is a pager; 0140 a phone reaches a host through the
human's own network, on a separate loopback listener; 0141 paired devices hold
scoped, revocable tokens; 0142 an agent's request is a record in the core,
answered with the key the human would press; 0143 phone notifications are Web
Push encrypted to the phone and sent by the core.

## 9. Risks and owner questions

Risks: iOS PWA push is the least proven part (M4 decides); the menu parser can
fall behind Claude's wording (safe fallback: "answer at your desk");
`tailscale serve` publishes the `*.ts.net` name in Certificate Transparency
logs; a stolen unlocked phone can approve until revoked; an agent on the host
can still read `core.json` ([11](11-security-model.md)).

Not checked: `tailscale serve` WebSocket proxying, Claude's hook timeout, real
iOS push delivery.

Owner questions:
1. Is Tailscale or a VPN acceptable for v1, without a hosted relay?
2. Is the push vendor seeing timing acceptable under "no telemetry"?
3. "Yes, and don't ask again": desk only, forever?
4. Interrupt from the phone (v1.1)?
5. The local desktop core as a phone target, later?
6. The name of the Home Screen app.
