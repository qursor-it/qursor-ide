# ADR-0157 — The repository has no documentation site

**Status.** Accepted (2026-12-14). Supersedes ADR-0051, ADR-0052, ADR-0055 and
ADR-0063, which decided the site and are kept as pointers.

## Context

`apps/docs` was the upstream project's site: a Docusaurus build with a hero
page, a user guide, a domain and an analytics account that belong to the
upstream project, and downloads for macOS, Linux and WSL, platforms this
repository's releases do not target. This repository never published it: no
workflow deploys it, the domain does not resolve to Locus, and the analytics
account is not ours. It still cost an install, a lint, a knip entry and a
workspace on every change, and it described a product and a set of downloads
that are not Locus.

## Decision

1. `apps/docs` is removed, with everything that only served it: its workspace
   entry in the knip configuration, the `mise run docs` task, the
   `capture:hero` script that filmed its hero, and the ignore rules for its
   build output.
2. The README and the specs are the documentation. The README images are still
   taken by `pnpm docs:shots` from the scripted world of ADR-0066 and ADR-0071;
   the brand assets in `assets/brand/` stay.
3. A Locus site, if there is ever one, gets its own ADR, its own domain and its
   own analytics decision. Nothing here reserves a place for it.
4. The ADRs that decided the upstream site (ADR-0051, ADR-0052, ADR-0055,
   ADR-0063) become pointers to this one; their text is in
   `tools/migrate-to-locus/history/`. The roadmap's `DONE.md` keeps its site
   entries as history of the upstream project.

## Consequences

- One workspace fewer: install, lint, typecheck and knip no longer walk a site
  that is not ours.
- The README no longer links to a site; the guide's pages are gone, and the
  guide images under `assets/images/guide/` remain only for what the README
  uses.
- ADR-0063's rule that the app counts nothing still holds, from
  `AGENTS.md` ("What this project does not do").
