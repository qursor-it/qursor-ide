# migrate-to-locus

One-time migration of an install of the earlier product (Qursor IDE, earlier
still factorai) to Locus (ADR-0156). This folder is the only place in the
repository that names them. Delete it once nobody runs the earlier app; the
lines elsewhere that use it are tagged `migrate-to-locus:`. The name check also lets a line that links the upstream repository (`github.com/Nightbr/factorai`) keep the upstream project's name, as the credit.

## Names

| Earlier | Locus |
|---|---|
| Qursor IDE, productName `qursor-ide` | Locus, `mainBinaryName` `locus` |
| identifier `it.qursor.ide` (`-dev`, `-windows-smoke`) | `it.qursor.locus` (`-dev`, `-windows-smoke`) |
| phone app "Locus", `it.qursor.locus`, crate `locus` | Locus Mobile, `it.qursor.locus.mobile`, crate `locus-mobile` |
| `%APPDATA%\it.qursor.ide\factorai.db` | `%APPDATA%\it.qursor.locus\locus.db` |
| `%LOCALAPPDATA%\it.qursor.ide\EBWebView` | `%LOCALAPPDATA%\it.qursor.locus\EBWebView` |
| install dir `%LOCALAPPDATA%\qursor-ide`, `HKCU\Software\Qursor\qursor-ide` | `%LOCALAPPDATA%\Locus`, `HKCU\Software\Qursor\Locus` |
| keychain target `ssh-vault-key.it.qursor.ide` | `ssh-vault-key.it.qursor.locus` |
| vault check `qursor-vault-v1` | `locus-vault-v1` |
| crate `qursor-core` / `qursor_core`, sidecar `qursor-core-<triple>` | `locus-core` / `locus_core`, `locus-core-<triple>` |
| desktop lib `factorai_lib` | `locus_lib` |
| npm scope `@factorai/*`, root package `factorai` | `@locus/*`, `locus` |
| MCP server `factorai`, tools `mcp__factorai__*` | `locus`, `mcp__locus__*` |
| `FACTORAI_*`, `QURSOR_*` | `LOCUS_*` |
| window globals `__FACTORAI_*` | `__LOCUS_*` |
| localStorage `factorai.*`, `qursor.servers`, `qursor.phoneLedger` | `locus.*` |
| handoff tag `qursor-handoff` | `locus-handoff` |
| server `~/.local/share/qursor`, unit `qursor-core.service`, herdr labels `qursor.*` | `~/.local/share/locus`, `locus-core.service`, `locus.*` |
| phone handshake `qursor-locus/1`, proof `qursor-locus-proof/1` | `locus/2`, `locus-proof/2` |
| repository `qursor-it/qursor-ide` | `qursor-it/locus` |

## What it does

Only the released Windows install is migrated. For a development or QA data
folder, run the migrator by hand with `--from-id it.qursor.ide-dev --to-id
it.qursor.locus-dev` (or `-windows-smoke`). Close that build first: only the
released install's processes are looked for. The vault key is found under the core's fixed keychain
service, `it.qursor.ide`, whatever the data folder: a development vault opens
after its key was copied by the released install's migration.

The installer runs `migrate-to-locus.exe` from its `PREINSTALL` hook, before
any Locus file is written. It:

1. Exits 11 if a marker says the migration already ran, and 10 if there is
   nothing to migrate.
2. Leaves alone a Locus data folder that already holds projects or sessions
   (exit 20); sets an empty one aside.
3. Waits for the earlier app, its core and their WebView2 processes to exit.
4. Stages into `it.qursor.locus.migrating`: the database after a WAL
   checkpoint, through `VACUUM INTO`, checked with `integrity_check` and row
   counts; the rest of the data folder except `core/core.json` and
   `core/core.lock`; the WebView2 profile without its caches.
5. Rewrites, in the copy only, the project paths the app generated for server
   agents (`…\it.qursor.ide\servers\<id>` becomes `…\it.qursor.locus\servers\<id>`).
   Also recomputes, in the copy, the Intelligence evidence ids the app minted
   (their hash domain changed), with the rows that refer to them.
6. Copies the vault key to the new keychain target, and reads it back.
7. Renames the staging folders into place and writes a marker on both sides.

Exit 30 means the earlier app, its core or its WebView2 profile was still in
use after `--wait-secs` (30 by default); nothing was changed. Exit 2 means the
arguments were refused (an unknown flag, or `--from-id` equal to `--to-id`).
`--dry-run` changes nothing, prints what it would do and exits 0 (or 11, 10, 20
or 30, as the real run would).

Any other exit code is a failure: the run has removed what it created (its
staging folders, and the keychain entry if it made it), and the installer
aborts with a message naming the log,
`%LOCALAPPDATA%\it.qursor.locus\migrate-to-locus.log`. The earlier app can
still be started and offers the update again. The earlier data folder is never
changed except for the WAL checkpoint and the marker; it stays as a backup.

After a 0 or 11, `POSTINSTALL` removes the earlier install: it runs
`"<dir>\uninstall.exe" /S _?=<dir>` (in place, so `ExecWait` waits; silent, so
app data is kept), then deletes `uninstall.exe`, the folder (only if nothing else
is in it), the Start-menu and desktop shortcuts, and the earlier Uninstall key
and `HKCU\Software\Qursor\qursor-ide`. It does nothing if Locus was installed
into the earlier folder. When the install is an update (`/UPDATE`), `PREINSTALL`
also lets the installer create the Start-menu and desktop shortcuts it would skip.

`build.mjs` builds the migrator into `dist/` (not committed), where
`installer.nsh` finds it; `scripts/build-core.mjs --bundle` runs it for a Windows
bundle.

## Servers

`server.sh` migrates a remote server's core: it refuses while herdr panes
labelled `qursor.*` are running, stops `qursor-core.service`, copies
`~/.local/share/qursor` to `~/.local/share/locus` (renaming the database),
installs `locus-core` and disables the earlier unit.

A persistent SSH tab (F49) reattaches to a tmux session named after it.
Locus names them `locus-*`, so a tab opens a fresh session after the update,
and the earlier `qursor-*` sessions keep running on that server until closed:
`tmux ls`, then `tmux attach -t <name>` to finish what was there, or
`tmux kill-session -t <name>`.

## Left behind

- `~/.claude/ide/*.lock` files an earlier core wrote (`ideName: "factorai"`)
  are no longer swept by Locus; they are harmless and can be deleted.

## History

`history/` keeps the text of the ADRs that were about the earlier names
(ADR-0075, ADR-0085, ADR-0088). It goes when this folder goes.
