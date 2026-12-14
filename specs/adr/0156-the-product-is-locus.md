# ADR-0156 — The product is Locus

**Status.** Accepted (2026-12-14). Supersedes ADR-0075, ADR-0085, ADR-0087 and
ADR-0088 wherever they name the product, its identifiers or its install.
Amends ADR-0024 (the development identifier), ADR-0029 (the MCP server's
name), ADR-0106 (the vault check), ADR-0131 §5 (herdr labels) and ADR-0135
(the server core's assets and unit). The earlier names, and how an install
that carries them is migrated, are recorded only in
[`tools/migrate-to-locus/`](../../tools/migrate-to-locus/README.md).

## Context

The desktop app and its phone companion had grown under two earlier names,
and both were still everywhere: in crates and packages, in the database file,
in environment variables, in the MCP server agents see, in the identifier that
names the data folder, and in every spec and ADR. Colleagues run the Windows
build and update it in place, so a rename that loses their projects, sessions,
settings or saved server secrets is not acceptable; neither is a codebase that
keeps the earlier names around for compatibility.

## Decision

1. **Names.** The desktop app is **Locus**; the phone app is **Locus Mobile**.
   Identifiers: `it.qursor.locus` (desktop, with `-dev` and `-windows-smoke`
   for development and QA) and `it.qursor.locus.mobile` (phone). Crates,
   packages, binaries, the database (`locus.db`), environment variables
   (`LOCUS_*`), window globals (`__LOCUS_*`), the MCP server (`locus`, so tools
   are `mcp__locus__*`), the keychain service, the core (`locus-core`), its
   server unit, paths and release assets, and herdr labels (`locus.*`) all
   carry the new name. The repository is `qursor-it/locus`.
2. **What keeps the company's name.** Only three things: the reverse-domain
   prefix of the identifiers (`it.qursor.`, and `it/qursor/` where Android
   turns it into folders), the GitHub organisation (`qursor-it`), and the
   publisher and copyright holder (`Qursor`, the company, already the bundle's
   publisher). The product is never called by it. The one other exception is the credit to the upstream project, on lines
   that link its repository.
3. **No compatibility code.** Locus reads no earlier name, path, key or
   variable. Everything that bridges an earlier install lives in one folder,
   `tools/migrate-to-locus/`, which can be deleted once colleagues have
   updated. Removing it needs that folder plus the lines elsewhere tagged
   `migrate-to-locus:`: its workspace entry, the release step that builds it,
   one import in the renderer's entry point, one include in the NSIS hooks,
   and the gate step that runs its name check, plus the root `package.json`
   `names:check` script and the `tools/**/*.test.mjs` glob of `test:scripts`
   (JSON cannot carry the tag). The earlier installers' own
   cleanups in the NSIS hooks are removed: an install older than the previous
   identifier change is not migrated.
4. **Migration runs once, from the installer.** Only the released Windows
   install is migrated; development, QA, macOS and Linux data start empty
   (the migrator can be run by hand on them). The first Locus installer runs
   the migrator from its NSIS `PREINSTALL` hook, before any Locus file is
   written. The migrator copies, never moves: the earlier data folder stays as
   a backup. It checkpoints the database's WAL, copies it with `VACUUM INTO`
   and checks the copy, copies the rest of the data folder except the core's
   runtime files, copies the WebView2 profile without its caches, copies the
   vault key into the new keychain entry, and only then renames its staging
   folders into place and writes a marker on both sides. It exits 0 when it
   migrated, 10 when there is nothing to migrate, 11 when a marker says it
   already ran, and 20 when a Locus folder already holds data, which it leaves
   untouched; any other code is a failure, after which it has removed what it
   created, and the installer aborts with a message saying where its log is.
   The earlier app can then still be started, and offers the update again.
   `POSTINSTALL` removes the earlier install, only after a 0 or 11, through
   that install's own uninstaller run in place and silently, which keeps its
   data, and then removes its shortcuts and registry keys.
5. **User content is not rewritten.** Paths, titles and conversation text in
   the database stay as they are, whatever words they contain. One
   exception is a path the app itself generated: the folder of a server
   agent's project inside the earlier data folder is rewritten to the new one.
   Agent sessions started there before the migration cannot be resumed.
   The other is the ids of Intelligence evidence, which the app derives from a hash
   whose domain carries the product's name: the migrator recomputes them, and
   the rows that refer to them, in the copy.
6. **Renderer state.** The renderer's persisted stores are renamed to
   `locus.*` keys by a shim imported first by the entry point, copying a key
   only when the new one is absent.
7. **The vault check** (amends ADR-0106). A master password is accepted when
   the vault's check value decrypts under it: the AES-GCM tag already proves
   the key, so its plaintext is not compared. An unlock that finds a check of
   another format reseals it with the current one. A keychain vault never
   reads the check. The migrator copies the vault file and its key and never
   opens the vault.
8. **Protocol.** The phone handshake's prologue and proof domain change, and
   the core protocol version is raised. Locus refuses a remote core with an
   older protocol version, with an error that names
   `tools/migrate-to-locus/server.sh`, which migrates a server's core. The
   script refuses while terminals labelled with the earlier name are still
   running there, since a renamed core would not find them again.
9. **The rename is checked, and the record rewritten once.** A gate step,
   `tools/migrate-to-locus/check-names.mjs`, fails on either earlier name in
   file contents and paths outside that folder and the exceptions of §2; the
   names it looks for are written only there. The product called by the
   company's name is caught in review. Specs and ADRs are rewritten to the new
   names once, as part of this change; "Locus" meaning the phone becomes
   "Locus Mobile" by hand. The ADRs that are about the earlier names
   (ADR-0075, ADR-0085, ADR-0088) keep only a pointer to this one, and their
   text moves to `tools/migrate-to-locus/history/`. Migration names in the
   database are kept, so no migration runs again; only comments inside them
   change. From then on ADRs are immutable again.

## Consequences

- An update from the earlier app installs Locus only if the earlier feed
  redirects to `qursor-it/locus` after the repository is renamed (nobody may
  create a repository under the old name afterwards), and the Locus release is
  signed with the same updater key and has a version above the last earlier
  release. Both are checked by hand before the first release.
- The installer must not skip the Start-menu and desktop shortcuts on a first
  install that arrives as an update.
- Permissions a user granted by hand to the earlier MCP tool names do not
  apply to `mcp__locus__*`. Taskbar pins and Windows notification settings
  start over, because the app's identity changes. The release notes say so.
- Every paired phone installs Locus Mobile as a new app and pairs again: its
  keys stay with the earlier app, and the old pairing handshake no longer
  matches. The earlier pairings in the database are dead and can be removed
  from the desktop.
- A remote server keeps the earlier core until `server.sh` runs on it; until
  then Locus cannot reach it.
- Earlier transcripts keep the earlier handoff tag, which Locus no longer
  strips from titles.
- Once nobody runs the earlier app, `tools/migrate-to-locus/` is deleted, and
  with it the history of the earlier ADRs and the name check.
