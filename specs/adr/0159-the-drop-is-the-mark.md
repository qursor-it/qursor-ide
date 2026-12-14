# ADR-0159 — The drop is the mark

**Status.** Accepted (2026-12-14). Ends the "mark is pending" state that
`specs/09-branding.md` B1 recorded after the rename (ADR-0156).

## Context

After the rename the app shipped a placeholder: the earlier gradient Q with
an arrow cursor, in the app, the favicon and every icon. The new mark has been
drawn: an organic drop in the brand's blue-to-violet gradient with a white dot
in it, a point with its locus around it. It comes as a transparent drawing, the
same drawing on a dark rounded tile, and an animated form.

## Decision

The drop is Locus's mark, on the desktop and on the phone.

- **One master.** `assets/brand/locus-icon.svg`, the drop on a transparent
  ground, is the master; the in-app copy, the favicon and every desktop icon
  (window, taskbar, installer, the core's tray) derive from it.
- **Untiled on the desktop, tiled on the phone.** Measured at 16 to 32px, the
  tile shrinks the drop to a speck while the bare drop reads at every size, so
  the desktop icons use the bare drop. A phone launcher wants an opaque square,
  so the phone's icons come from `locus-icon-tile.svg`.
- **The animated form is kept as a reference** (`locus-mark-animated.svg`).
  Where the app may move the mark is a separate decision.
- **Left for later.** The lockups, the social preview and the hero film still
  show the earlier mark, and `specs/09-branding.md` says so until they are
  regenerated.

## Consequences

Every icon in `apps/desktop/src-tauri/icons/` and `apps/mobile/src-tauri/icons/`
is regenerated with `tauri icon` (B7). An installed app shows the new icon
from the release that carries this change. The SVG generator that drew the
drop is not part of this repository: the masters are its output, and a change
to the mark replaces them.
