# Branding

The name, the palette, the type, and how the shipped assets are produced. This
is a contract like every other spec: if the code and this file disagree, one of
them is wrong and gets fixed.

The desktop app is **Locus**; its phone companion is **Locus Mobile**
(ADR-0156). "Locus" on its own always means the desktop app. Assets live in
[`assets/brand/`](../assets/brand/).

---

## B1 — The mark

**The drop** ([ADR-0159](adr/0159-the-drop-is-the-mark.md)): an organic blob
in a blue-to-violet gradient (`#7193c8` top left to `#694f9c` bottom right) with
a white dot inside it, on a 64-unit grid. The concept is a point with its locus
around it: the dot is where a session is, the blob is everything that can be
reached from it.

The master is `assets/brand/locus-icon.svg`, the drop on a transparent ground.
It is full colour only and does not take `currentColor`. The app draws it as an
image from `apps/desktop/public/locus-mark.svg`, a copy of the master.

The phone's launcher icon is the same drop on a dark rounded tile
(`locus-icon-tile.svg`), because a phone launcher wants an opaque square. On
the desktop the drop goes untiled: at 16 to 32px a tile shrinks it to a speck,
and the bare drop reads at every size.

The mark has an animated form, `locus-mark-animated.svg`: the blob slowly
changes shape and the dot drifts, on a seamless 7-second loop whose first frame
is the still master. It is a reference copy; where the app may move the mark is
decided separately.

---

## B4 — Palette

The palette is dark-only for the website and the app's dark theme, and has a
light theme of its own for the app.

| Token | Hex | Use |
|---|---|---|
| Black | `#000000` | website ground; the app uses the step below |
| Ground | `#0a0a0a` | the app ground and website surface |
| Border | `#242424` | hairlines (`#383838` for strong borders) |
| Text | `#ededed` | focused text |
| Muted | `#8f8f8f` | metadata (`#a1a1a1` for secondary text) |
| Blue | `#7193c8` | the accent, `--primary`, `--accent`, `--ring`, `waiting` |
| Violet | `#694f9c` | the mark's gradient end; light-theme `--dev` |
| Light violet | `#9b86d9` | dark-theme `--dev` |

The mark's gradient runs from Blue to Violet, top left to bottom right.

In `packages/ui/src/styles/globals.css` the accent is `oklch(65.9% 0.088 259)`
(`#7193c8`) in the dark theme: 6.3:1 against `--background`, with near-black
`--primary-foreground` at the same ratio on it. The **light theme keeps its own
darker blue** (`oklch(48.9% 0.102 262)`, `#3f5f9a`, 6.3:1 against white), because
`#7193c8` on white is only about 3:1. One brand blue does not mean one token
value in every theme.

---

## B5 — Assets

| File | What it is |
|---|---|
| `locus-icon.svg` | the app icon master, the drop on a transparent ground; every desktop icon derives from this |
| `locus-mark.svg` | the mark on its own, the same drawing as the master |
| `locus-icon-tile.svg` | the drop on a dark rounded tile, the master of the phone's icons |
| `locus-mark-animated.svg` | the animated form (B1), for reference |
| `locus-icon-1024.png`, `locus-icon-256.png` | raster masters, for release art and anywhere a PNG is required |
| `locus-lockup.svg`, `locus-lockup.png` | mark + wordmark on a dark ground, for places outside the app (a README, a release page, a social card); **still the earlier mark, pending regeneration** |
| `locus-social-github.png` | 1280 × 640, the repository's social preview, uploaded by hand in the repository settings (under 1 MB, GitHub's limit); **still the earlier mark, pending regeneration** |
| `locus-hero.mp4`, `locus-hero.webm` | a short film of the upstream site's hero, kept as a release asset; the script that captured it left with the site (ADR-0157) |

`apps/desktop/public/favicon.svg` and `apps/desktop/public/locus-mark.svg` are
copies of the icon master, kept by hand
(nothing enforces it), because Vite only serves `public/`.
Anything standalone and single-fill has to set an explicit `fill`: `currentColor`
has nothing to inherit when an SVG is the document.

The lockups in `apps/desktop/public/` that the README shows
(`locus-lockup-dark.png`, `locus-lockup-light.png`) and the hero film still carry
the earlier mark, pending regeneration.

---

## B6 — Rules

- **Minimum size 16px.**
- **Clear space** of an eighth of the icon's width between it and anything else.
- **No effects inside the app, a dock, a README or a release page.** One
  exception, for marketing surfaces only (a launch video, a site hero),
  decided in
  [ADR-0051](adr/0051-the-site-workspace.md): a
  *transient* effect during a scene is allowed while the scene plays, provided
  the mark is the exact master at rest before and after.
  [ADR-0052](adr/0052-the-mark-on-marketing-surfaces.md)
  widens it: on those surfaces the mark may also carry a *material* at rest.
  A site's navbar and favicon stay flat.
- **Do not recolour the mark** outside the palette above.
- The 28px header mark, 112px workspace and first-run marks and 64px About mark share one loop while focused. The shell keeps one workspace SVG mounted across mode switches. A switch must preserve the animated shape without restarting or seeking the timeline. Reduced motion keeps them still (ADR-0163).

---

## B7 — Regenerating the icons

`tauri icon` produces the whole `src-tauri/icons/` tree — the PNGs listed in
`tauri.conf.json`, plus `icon.icns` (macOS) and `icon.ico` (Windows):

```bash
cd apps/desktop && pnpm tauri icon ../../assets/brand/locus-icon.svg
```

The phone's icons come from the tiled master. `tauri icon` writes more files
than the phone ships, so write them elsewhere and copy over only the files
`apps/mobile/src-tauri/icons/` already holds:

```bash
cd apps/mobile && pnpm tauri icon ../../assets/brand/locus-icon-tile.svg -o <tmp>
```

The Android project builds from its own copies: copy the generated
`android/mipmap-*` files into `apps/mobile/src-tauri/gen/android/app/src/main/res/`
as well. The adaptive icon's background colour
(`icons/android/values/ic_launcher_background.xml`) is the tile's `#0B0B0F`, so a
launcher's mask shows no light corners around the tile.

**Feed it the SVG, not a raster master**: `tauri icon` then rasterises each size
natively from vector. The command overwrites; nothing in `src-tauri/icons/`
should ever be edited directly.

**Regenerating the icons does not rebuild the app.** `tauri-build` does not
declare the icon files as `rerun-if-changed`, so `cargo build` after a
`tauri icon` run keeps the *old* window icon, silently. Touch the config to
force it:

```bash
touch apps/desktop/src-tauri/tauri.conf.json && cargo build
```

Do not confirm the result by grepping the binary for the PNG bytes: the window
icon is decoded to raw RGBA at build time. Read `_NET_WM_ICON` off the running
window instead.

On Linux the panel and dock read the `.desktop` entry's `Icon=` and the `hicolor`
theme files, not the window icon, so an icon in the bundle is not sufficient;
that is what roadmap item 18 (#24) still has open.

---

## B8 — The name inside the app

`components/brand/Brand.tsx` exports:

| Export | What it draws |
|---|---|
| `Brand` | the header lockup: the mark, then the wordmark |
| `BrandWordmark` | `Locus`, one text node |
| `BrandIcon` | the mark at 112px on Home and 64px on first run and in the settings modal's About section (F29) |

**Wordmark rule: the name is set one way in this app** — `Locus`, bold, in the
surrounding text colour, one word that reads, selects and copies as one.
Anywhere the product is named in chrome — header, empty state, about box — uses
`BrandWordmark` rather than spelling the string out, so there is exactly one
place to change it. Only the phone app's launcher label says `Locus Mobile`; its screens say `Locus`.

---

## B10 — The tagline

> **Agentic Development Environment (ADE) for the AI era**

One string, and it is the *description* — the line that goes in metadata
fields, where something machine-read and self-explanatory is wanted.

It is deliberately not the README's opening, which is **"IDE is dead. Long live
the ADE"**. That is a hook: it is better at making someone read the next
sentence and worse at telling a package manager or an application menu what this
program is. Keeping both, each in the place it works, is the point — do not
"unify" them.

Every place the tagline is repeated, and they must match:

| Where | Field |
|---|---|
| `package.json` (root) | `description` |
| `apps/desktop/package.json` | `description` |
| `apps/desktop/src-tauri/Cargo.toml` | `description` |
| `apps/desktop/src-tauri/tauri.conf.json` | `bundle.shortDescription` |
| GitHub repository | About → description |

`bundle.shortDescription` is what the bundler writes into the generated
`.desktop` entry's `Comment`, so it is the line that shows under the name in an
application launcher.
