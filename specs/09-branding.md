# Branding

The name, the palette, the type, and how the shipped assets are produced. This
is a contract like every other spec: if the code and this file disagree, one of
them is wrong and gets fixed.

The desktop app is **Locus**; its phone companion is **Locus Mobile**
(ADR-0156). "Locus" on its own always means the desktop app. Assets live in
[`assets/brand/`](../assets/brand/).

---

## B1 — The mark

**The mark is pending.** It is being redesigned. The concept is a point with its
locus around it: the point is where a session is, the locus is everything that
can be reached from it.

Until the new mark lands, the app ships a placeholder gradient mark
(`apps/desktop/public/locus-mark.svg`, full colour only, drawn by the `Brand`
components as an image) and the icon files in `assets/brand/` are placeholders
too. Nothing in this file specifies their geometry, and nothing should be built
that depends on it. When the new mark is drawn, B1 and B5 are written from it.

Locus Mobile uses the same mark and palette on the phone.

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

The placeholder mark's gradient is `linear-gradient(118deg, #7193c8 0%, #694f9c
100%)`.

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
| `locus-icon.svg` | the app icon master — every shipped icon derives from this |
| `locus-mark.svg` | the mark on its own |
| `locus-icon-1024.png`, `locus-icon-256.png` | raster masters, for release art and anywhere a PNG is required |
| `locus-lockup.svg`, `locus-lockup.png` | mark + wordmark on a dark ground, for places outside the app (a README, a release page, a social card) |
| `locus-social-github.png` | 1280 × 640, the repository's social preview, uploaded by hand in the repository settings (under 1 MB, GitHub's limit) |
| `locus-hero.mp4`, `locus-hero.webm` | a short film of the upstream site's hero, kept as a release asset; the script that captured it left with the site (ADR-0157) |

`apps/desktop/public/favicon.svg` is a copy of the icon master, kept by hand
(nothing enforces it), because Vite only serves `public/`.
Anything standalone and single-fill has to set an explicit `fill`: `currentColor`
has nothing to inherit when an SVG is the document.

The amber icon (`locus-icon.svg` and the rasters derived from it) is the earlier mark, kept until the new logo lands (B1); these files are then replaced.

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

---

## B7 — Regenerating the icons

`tauri icon` produces the whole `src-tauri/icons/` tree — the PNGs listed in
`tauri.conf.json`, plus `icon.icns` (macOS) and `icon.ico` (Windows):

```bash
cd apps/desktop && pnpm tauri icon ../../assets/brand/locus-icon.svg
```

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
| `BrandIcon` | the mark at 64px, for the settings modal's About section (F29) |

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
