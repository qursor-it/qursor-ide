# 20 — Switch to Orca, or keep Qursor? (2026-12-09)

**Status: recommendation, the owner decides.** Written by an independent agent,
given no earlier conclusion. It measured Qursor and checked Orca's public pages.

## Facts

- **Qursor:** about 1,200 files, ~96k lines of TS, ~80k of Rust, 137 ADRs,
  features F1-F51, MIT. The remote runtime P0-P4 is in `develop`.
- **Orca** (pages read 2026-12-09): MIT (Lovecast Inc.); ~29.8k commits; several
  releases a day; Electron and `node-pty`, ~3.7M lines of TS by our earlier count.
  - **Telemetry:** PostHog as a dependency, opt-out (toggle, `DO_NOT_TRACK=1`,
    `ORCA_TELEMETRY_DISABLED=1`).
  - **Agents:** terminal agents run the official CLI. Native Chat uses the
    Claude Agent SDK and is preselected for new users.
  - **Credentials:** usage is read with the user's Claude Code token; saved
    accounts and an account switcher.
  - **Mobile:** direct over LAN or Tailscale, or through Orca's relay with an
    Orca sign-in. A paired phone can type into terminals.

Not verified from source: telemetry's default, which login Native Chat uses,
how accounts are stored. The docs site did not resolve from the session.

## Options

| | Gain | Lose or break | Effort |
|---|---|---|---|
| A. Switch to Orca | Everything at once: mobile, relay, push, Windows, ~30 agents | The owner's rules do not hold: telemetry opt-out, Agent SDK chat by default, token reading, phone types into terminals, no delegation policy; all Qursor code and ADRs dropped | 1-3 gp to move one's own work |
| B. Fork Orca | Orca's breadth plus our governance | All of A until stripped; a fork of ~3.7M lines with several releases a day freezes within weeks | 40-80 gp, then a permanent merge cost |
| C. Keep Qursor, copy Orca's designs | Rules kept by construction; Rust core and herdr already shipped | Orca's breadth, unless built | Phone 34-52 gp ([19](19-phone-app-orca-style.md)) |
| D. Qursor talks to Orca's phone app | A store app for free | Orca's RPC, handshake and bundles change daily; its phone types freely; relay needs an Orca account | Open-ended; not viable |

## Recommendation: C

1. Orca breaks four of the owner's hard rules by default, and they cannot be
   fixed from outside.
2. Orca's zero-setup reachability is a hosted service with an account. Without
   it, Orca's phone path is LAN or Tailscale, which Qursor can build.
3. A fork cannot keep up with Orca's size and pace.
4. Qursor's governance (ADR-0110, 0119, 0131-0138) is the part Orca does not
   have, and it is built.
5. Provider terms: Qursor runs the unmodified CLI with the login in the terminal.

What to copy: pairing offers and per-device revocable tokens; loopback bind and
refusal of public addresses; later, a self-hostable E2EE relay modelled on
Orca's splice design; OSC 7501 as a status fallback.

## When the answer changes

- Qursor is a personal tool, not a product: switch to Orca with telemetry off,
  terminal agents only, no relay, phone over Tailscale.
- A store app with zero setup is a must: someone runs a service, Orca's or ours.
- Orca removes telemetry, drops the Agent SDK default and publishes a stable
  protocol: then D is worth a spike.

## Owner questions

1. What is Qursor for: a public product, a personal tool, or open source with
   contributors?
2. How many person-days a month? MVP (3-5), phone (34-52), file and git over the
   core (25-40).
3. Is Tailscale or a VPN acceptable, or is a zero-setup store app required?
4. A self-hosted relay: ever, or never?
5. Any Orca feature you cannot live without (browser panes, cloud VMs, bots,
   30 agents)?
