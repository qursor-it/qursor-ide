# ADR-0160 — The mark moves in two places, and motion is a setting

**Status.** Accepted (2026-12-14). Builds on ADR-0159, which kept the drop's
animated form as a reference without deciding where it plays.

## Context

The drop has an animated form: the blob slowly changes shape and its dot
drifts, on a seamless 7-second loop. The human wants the mark to move where it
should and can, without costing performance, and a way to turn animations off.
The app already restrains motion (DESIGN.md: one pulsing dot, the first-run
halo, nothing else that loops), and it honoured the system's reduced-motion
preference only in a few places, by hand.

## Decision

**Where the mark moves.** In two places, where nothing else is moving:

- **About** loops it, at 64px, while the settings modal shows that section.
- **The first-run hero** plays one cycle at 40px above the wordmark, then rests
  on the still frame. A loop there would compete with the halo, the screen's
  "your move" signal.

Everywhere else the mark is still: the sidebar, the favicon and every icon.
The sidebar mark does not animate while agents work; the session header's dot
already says that.

**How it is drawn.** Inline SVG with SMIL, no script timers. The animated form
is the same drawing with `<animate>` children; when motion is reduced they are
not rendered at all, which leaves the still frame. The loop in About pauses
while the window is hidden or unfocused. The repaint is a 64px square.

**The setting.** Settings → Appearance → **Animations**: System, On or Off,
System by default. System follows the OS's reduced-motion preference and
switches with it. It is a renderer preference, applied as `data-motion` on the
document element, and it decides every animation in the app: one CSS rule
ends animations and transitions at once when motion is reduced, and the
`motion-safe` / `motion-reduce` variants read the same attribute. Spinners keep
turning: they are the only sign that work is in progress.

## Consequences

The halo and the session dot's pulse hold still when motion is reduced, as
DESIGN.md already said they should under the OS preference. Menus and dialogs
appear without their fade and zoom. A new animation needs no guard of its own:
the global rule covers it, and SMIL is the one exception, handled by not
rendering it.
