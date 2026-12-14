# ADR-0156 — The product is Locus

**Status.** Accepted (2026-12-14). Supersedes ADR-0075, ADR-0085, ADR-0087 and
ADR-0088 wherever they name the product, its identifiers or its install. The
earlier names, and how an install that carries them is migrated, are listed
only in [`tools/migrate-to-locus/README.md`](../../tools/migrate-to-locus/README.md).

## Context

The desktop app and its phone companion had grown under two earlier names,
and both were still everywhere: in crates and packages, in the database file,
in environment variables, in the MCP server agents see, in the identifier that
names the data folder, and in every spec and ADR. Colleagues run the Windows
build and update it in place, so a rename that loses their projects, sessions,
settings or saved server secrets is not acceptable; neither is a codebase that
keeps the old names around for compatibility.

## Decision

1. **Names.** The desktop app is **Locus**; the phone app is **Locus Mobile**.
   Identifiers: `it.qursor.locus` (desktop, with `-dev` and `-windows-smoke`
   for development and QA) and `it.qursor.locus.mobile` (phone, never
   released, so free to change). Crates, packages, binaries, the database
   (`locus.db`), environment variables (`LOCUS_*`), window globals
   (`__LOCUS_*`), the MCP server (`locus`, so tools are `mcp__locus__*`), the
   keychain service, the core (`locus-core`), its server unit and paths, and
   herdr labels (`locus.*`) all carry the new name. The repository is
   `qursor-it/locus`.
2. **What keeps the company's name.** Only three things: the reverse-domain
   prefix of the identifiers (`it.qursor.`), the GitHub organisation
   (`qursor-it`), and the publisher and copyright holder (`Qursor`, the
   company). The product is never called by it.
3. **No compatibility code.** Locus reads no earlier name, path, key or
   variable. Everything that bridges an earlier install lives in one folder,
   `tools/migrate-to-locus/`, which can be deleted once colleagues have
   updated: removing it needs only that folder, its workspace entry, one
   import in the renderer's entry point and one include in the NSIS hooks,
   each tagged `migrate-to-locus:`.
4. **Migration runs once, from the installer.** The first Locus installer
   runs the migrator from its NSIS `PREINSTALL` hook, before any Locus file is
   written, and removes the earlier install from `POSTINSTALL` through that
   install's own uninstaller. The migrator copies, never moves: the earlier
   data folder stays as a backup. It checkpoints the database's WAL, copies it
   with `VACUUM INTO`, checks it, copies the rest of the data folder and the
   WebView2 profile without caches, copies the vault key into the new keychain
   entry, and only then renames its staging folders into place and writes a
   marker on both sides. Any failure rolls back and aborts the install, so
   Locus is never installed without its data and the earlier app still runs.
   A second run, or a Locus folder that already holds data, changes nothing.
5. **User content is not rewritten.** Paths, titles and conversation text in
   the database stay as they are, whatever words they contain. The one
   exception is a path the app itself generated: the folder of a server
   agent's project inside the old data folder is rewritten to the new one.
   Agent sessions started there before the migration cannot be resumed.
6. **Renderer state.** The renderer's persisted stores are renamed to
   `locus.*` keys by a shim imported first by the entry point, copying a key
   only when the new one is absent.
7. **The vault check.** A vault opens when its check value decrypts at all:
   the AEAD tag already proves the key. The check is resealed with the new
   value on the next write. A vault sealed under a master password, which the
   migrator cannot open, keeps working.
8. **Protocol.** The phone handshake's prologue and proof domain, and the
   core protocol version, change with the name. A Locus desktop refuses a
   remote core of the earlier name with a clear error; a server is migrated by
   `tools/migrate-to-locus/server.sh`.
9. **The rename is checked.** A gate step fails on an earlier name outside
   `tools/migrate-to-locus/` and the three exceptions of §2. Specs and ADRs are
   rewritten to the new names once, as part of this change; from then on ADRs
   are immutable again.

## Consequences

- An update from the earlier app installs Locus only if the earlier feed
  redirects to `qursor-it/locus` after the repository is renamed, and the
  Locus release is signed with the same updater key and has a higher version.
  Both are checked by hand before the first release.
- The installer must not skip the Start-menu shortcut on a first install that
  arrives as an update, and must set the publisher explicitly, or it would be
  taken from the identifier.
- Permissions a user granted by hand to the earlier MCP tool names do not
  apply to `mcp__locus__*`. Taskbar pins and Windows notification settings
  start over, because the app's identity changes. The release notes say so.
- A remote server keeps the earlier core until `server.sh` runs on it; until
  then Locus cannot reach it.
- Earlier transcripts keep the earlier handoff tag, which Locus no longer
  strips from titles.
- Once nobody runs the earlier app, `tools/migrate-to-locus/` is deleted and
  the gate step's exception for it goes with it.
