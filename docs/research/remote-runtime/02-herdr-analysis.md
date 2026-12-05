> **Sintesi (it).** herdr-core (Apache-2.0, Rust, binario unico `hc`) separa il *core* dai processi
> *holder* che possiedono i PTY: i programmi sopravvivono a crash, riavvio e aggiornamento del core.
> API pubblica JSON-RPC su socket Unix / named pipe, modalità a frame con canali per terminale, schema
> OpenRPC che "cresce soltanto". Remoto: `ssh -T host herdr-core connect`. Nessuna autenticazione oltre
> ai permessi del socket e a SSH. Un solo maintainer principale, storia pubblica di 6 settimane, 0.x.
> Modalità supportata: **solo A (daemon esterno)**. Il §11 qui sotto descrive il tentativo di build da
> sorgente; lo spike ha poi usato il binario ufficiale 0.1.23 (SHA-256 verificato): vedi `15-poc-results.md`.
> Il resto del documento è il rapporto di analisi originale, in inglese.

# herdr-core / herdr-app: should Qursor use it as a remote execution backend?

Sources: herdr-core @ `b8d69a103b9e6d607de2a833362d4abbd0cb59d7` (v0.1.23 + commits to 2026-12-05) and
herdr-app @ `a5b0c75000d0c23e2afbc55d096daf085b7a4982` (v0.1.20), both under
`<scratch>/ext/`. Paths below are relative to
`herdrdev__herdr-core/crates/herdr-core/src/` unless prefixed. Everything here was read from code;
the docs were checked against it. (The clones were shallow, so I unshallowed `.git` to get history. No tracked files changed.
I also ran `git submodule update --init` for `vendor/ghostty`.)

## 1. Architecture (verified in code)

One Cargo workspace with two crates (`Cargo.toml`: `members = ["crates/*"]`, `publish = false`, `license = "Apache-2.0"`):

| crate | what |
|---|---|
| `crates/herdr-core` (v0.1.23) | **one binary `herdr-core`** (alias `hc`) plus a `lib.rs` exposing ~40 `pub mod`s. The same executable runs as CLI, core daemon (`serve`), holder (`hold --socket …`), Home service (`home serve`) and `connect` bridge. |
| `crates/ghostty-vt` | FFI binding to upstream **libghostty-vt**, built from the `vendor/ghostty` submodule with **Zig 0.16** (`crates/ghostty-vt/build.rs`). |

About 56.7k Rust lines and 48 integration test files. Deps include tokio (current-thread runtime in the core), iroh/noq/rustls/aws-lc (Home), hyper, clap and schemars.

### Processes: yes, there is a separate holder that owns the PTYs
- **Holder** (`holder.rs`, module doc: "owns every PTY, is every program's parent, always reads output. Spawn, pump, resize, signal, reap. No parsing, no policy"). It keeps a ~1 MiB raw tail per terminal (`TAIL_BYTES`) so a crashed core can rebuild screens. `Holder::supervise` **restarts a crashed core itself**, with exponential backoff (`client::spawn_core`). A holder exits once it has no terminals and no core.
- **Core** (`server.rs::serve`) holds `core.lock` (one per session) and serves the client socket. On start, `runtime/holders.rs::Core::attach_all` connects to every `<session>.holder.<8hex>.sock` it finds and *adopts* their terminals (`take_over`). Live records that no holder claims become `stopped_by_restart`.
- **Core↔holder wire** (`holder_proto.rs`): `[kind u8][terminal u32 LE][len u32 LE][payload]`, `VERSION = 1`. Message kinds are HELLO/SPAWN/INPUT/RESIZE/SIGNAL/RELEASE/GOODBYE/FOREGROUND/DRAIN and WELCOME/TAIL/OUTPUT/SPAWNED/EXITED/… "The newest Hello owns" the holder.
- **Holders are per build** (`runtime/holders.rs::start_holder`: "A holder of our build for new terminals"). After an update the new core adopts the old holder, sends it `DRAIN` (take no new terminals, exit after the last one), and starts a new-build holder for new terminals.
- **Surviving restart or update**: `cli/update.rs::update` swaps the binary and does a planned restart. `restart.rs` saves the environment as a short-lived handoff (`restart-env.json`, valid 3 min). The holder keeps the PTYs and the new core re-adopts them; screens come from the saved `.snap` files plus the holder's tail offsets (`raw_offset`/`saved_offset`, marked `screen: exact|inexact`, `runtime/holders.rs:256`). A plain SIGTERM keeps terminals too (`restart::on_sigterm`).

### Daemon start (systemd / launchd)
- There is **no installed unit for the core**. The CLI/app autostarts it on demand (`client::connect_or_start`, `client::spawn_core`, `client::spawn_detached`).
- **Linux**: core and holders are each started as a **transient systemd user service** through `systemd-run --user --collect --service-type=exec`, with `KillMode=process`, `OOMPolicy=continue`, `RuntimeDirectoryMode=0700` and an EnvironmentFile (`platform/systemd.rs::spawn`, `unit_args`). This means a desktop crash, a logout or the end of an SSH login cannot take them down. It also tries `loginctl enable-linger` (`platform/systemd.rs::linger`). Without a user manager (or with a custom `XDG_RUNTIME_DIR`) it falls back to a plain detached spawn and prints "the core ends with whatever started it".
- **macOS**: launchd jobs with `RunAtLoad=false`, `KeepAlive=false`, `AbandonProcessGroup` (`platform/macos_launchd.rs`).
- Only **Home** (the optional iroh mesh service) installs a persistent unit (`WantedBy=default.target`) or a LaunchAgent (`platform/home_service.rs`).
- **After a reboot, nothing restarts the core** until a client calls it.

### PTY / process ownership and kill
- `platform/unix.rs::spawn_pty` calls `openpty`, `setsid()` plus `TIOCSCTTY` in `pre_exec`, clears the environment and sets an explicit env, and makes the master non-blocking.
- Signals go to the session-leader process group and the current foreground group (`Pty::signal`, `killpg`). When a program ends, `Pty::hang_up` sends SIGHUP+SIGCONT.
- Kill escalates **HUP → TERM → KILL** (500/500/2000 ms) in `runtime.rs::Core::kill`.
- `sweep.rs` handles abandoned processes: cleanup tokens (`HC_SCOPE`) are inherited by descendants, so even detached children of a lost holder are swept. Deliberately detached programs (`nohup`, `setsid`) survive a normal close (CHANGELOG 0.1.19).
- Windows uses job objects (`platform/windows_pty.rs`).

### Terminal state, scrollback and persistence
- The emulator is **libghostty-vt** (upstream Ghostty master, MIT), not vt100 (`crates/ghostty-vt/src/lib.rs`: `ghostty_terminal_*`, `ghostty_snapshot_encode_alloc`/`decoder`, key encoder).
- Scrollback is `history_mb`, default **5 MB per live terminal** (`config.rs::Config`). The default headless size is 200x120 (`headless`).
- Screens are snapshotted to `<state>/screens/<tN>.snap` (`runtime.rs::snapshot_path`, written in `save_when_due` and on stop). The registry is saved atomically by `runtime/persistence.rs::RegistryWriter`.
- `stitch.rs` reads a full-screen app's history by scrolling it.

### Restoration after a crash or reboot
- **Core crash**: the holder keeps the programs and restarts the core, and screens are rebuilt from the tail plus snapshot. Programs never stop.
- **Holder crash or reboot**: the programs are gone (`holder_lost` / `stopped_by_restart`).
  - With `--keep` (`terminal.keep`, `kept.rs`), the record stays `live` and gets a **fresh shell** in its last folder (backoff 1.5 s, 3, 6, 12, 30, then 60 s). If the program declared a resume command through **OSC 7577** (`resume/protocol.rs`), that command is relaunched instead (v0.1.23; "pi does").
  - The original command is never re-run blindly.
  - `restore_screen = true` (off by default) prints the last saved screen above the new shell (`kept.rs:63-145`).
  - Claude Code, Codex and OpenCode do **not** emit OSC 7577, so after a reboot you get a shell, not the agent. An agent's process memory cannot survive a reboot anyway.

### Attach, detach, multiplexing and reconnection
- `terminal.attach` (framed mode) opens one channel per viewer. Any number of clients can attach to the same terminal.
- Size follows **"last active viewer leads"**; with `size_control` negotiation the core sends ordered SIZE_CONTROL notices. `observe: true` gives a watch-only stream that never types or resizes.
- Flow control: a stream starts with 256 KiB of credit (`wire.rs::WINDOW`) and the viewer sends CREDIT. A viewer more than 4 MiB behind gets a fresh repaint instead of the backlog (`MAX_PENDING`). A stalled stream never blocks channel 0 (`wire.rs::Outbox`).
- Detach: the viewer sends CLOSE and the core echoes an empty CLOSE. When the program exits, the core sends CLOSE `{"reason":"exited",…}`.
- **Reconnection is client-driven**: reconnect, call `hello`, then `events.subscribe` (snapshot + `seq`), then attach again. The first paint is the current screen plus optional `history` lines. `seq` restarts with each core process. herdr-app's `hc.rs::Stream::Lost` says to "reattach later".
- herdr-app keeps its layouts in the core through `doc.get`/`doc.set` (optimistic `version`, 1 MiB per document, `docs.json`), so a reconnecting window rebuilds its UI from the core.

### Events
`events.subscribe` takes filters `terminal`, `children_of`, `labels` and `docs`. Notifications are JSON-RPC without an id: `event` (`created`, `lost`, `restarted`, `keep`, `finished`, `removed`, `status`, `turn`, `title`, `labels`, `size`, `foreground`, `doc`), `heartbeat` every 15 s, and `missed` with a fresh snapshot (`events.rs`, `schema/README.md`). Terminals on added machines are merged into the same stream as `machine/tN`.

### Status
Status comes **only from OSC 7501** (the "Program Status Protocol"; `status.rs`; CONTRIBUTING: "We don't add per-agent integrations or hooks"). Neither repo ships a Claude Code, Codex or OpenCode hook that emits 7501. Qursor would have to provide those (for example Claude Code hooks writing OSC 7501 to the TTY). Without it, an agent has no status.

### Agents, parents, notes, templates
- `terminal.run` takes `parent`, `no_parent`, `die_with_parent`, `outlive_parent`, `no_notify` and `rm`. Each terminal gets `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET`, so an agent running `hc run` inside it becomes its parent.
- `notes.rs` types marked "notes" about a child into the parent agent only when the parent can take them, waiting for unsent drafts (`draft_wait`, `notes_quiet`). `notes::Job::Orphaned` ends children whose parent ended.
- `templates.rs` reads Markdown with front-matter (`command`, `description`) from `~/.config/herdr-core/templates/`; the body is the first message.
- `terminal.send` pastes text and presses Enter after quiet; `terminal.keys` sends named keys; `terminal.wait` waits for a turn, an exit or output.
- `hc --skill` prints an agent manual (`SKILL.md`).

## 2. Public API: transport, framing and a client recipe

- **Endpoint** (`paths.rs::Paths::from_env`, `platform/unix.rs::endpoints`): `$XDG_RUNTIME_DIR/herdr-core/<session>.sock`, else `/run/user/<uid>/herdr-core/`, else the state directory. The session defaults to `default` (`HC_SESSION`). Overrides: `HC_SOCKET` or `socket` in config. On **Windows** it is a named pipe `\\.\pipe\herdr-core-<USERNAME>-<session>.sock` (`platform/windows.rs::endpoints`). There is **no TCP listener**.
- **Plain mode** (`server.rs::connection`): JSON-RPC 2.0, one message per line, **one request at a time per connection**. Errors use `code` and `data.kind`/`data.hint` with stable kinds (`rpc.rs`). After `events.subscribe` a plain connection carries only notifications.
- **Framed mode**: send `{"jsonrpc":"2.0","id":0,"method":"hello","params":{"framed":true}}\n`, read one reply line, and every byte after that is frames: `[channel u32 LE][kind u8][len u32 LE][payload ≤16 MiB]` (`wire.rs`).
  - Kinds: 0 DATA, 1 CREDIT (u32), 2 CLOSE, 3 RESIZE (u16 cols, u16 rows), 4 FOCUS, 5 FACTS (JSON), 6 AUTOMATIC_INPUT, 7 SIZE_CONTROL.
  - Channel 0 is JSON-RPC in both directions, with concurrent calls.
  - `hello` result: `generation` (protocol generation, currently 1), `version`, `core`, `methods[]`, `features[]` (`automatic_input`, `size_control`, `resize_notifications`, …).
- **Run**: `terminal.run {argv|line, cwd, env, name, labels, keep, size:{cols,rows}, …}` returns a `Terminal` record with `address` (e.g. `t3`).
- **Stream output**: `terminal.attach {terminal, cols, rows, history?, observe?}` returns `{channel}`. Then read DATA frames on that channel (first paint, then raw output), send CREDIT as you consume, send input as DATA on the same channel, and send RESIZE frames.
- **Without attaching**: `terminal.read {terminal, lines}` returns the screen text plus history; `terminal.send {terminal,text}`; `terminal.keys {terminal, keys:["ctrl+c"]}`; `terminal.kill`.
- **Remote**: `hc connect` bridges stdio to the socket byte for byte (`cli.rs::connect`) and autostarts the core (`platform::connect_for_app` → `client::connect_or_start`). So **`ssh -T vps herdr-core connect` gives you the remote core's API over SSH stdio**. This is exactly how herdr-app connects locally (`herdr-app/src/hc.rs::Core::connect` spawns `hc connect` and sends framed `hello`) and how core-to-core machine links work (`machines.rs:280`: `ssh -T <target> "sh -c '… exec herdr-core connect'"`).
- **Schema**: `schema/hc.openrpc.json` (OpenRPC 1.3.2, 39 methods, JSON Schema components), also served by `rpc.discover` / `hc schema`. It is generated from `api/types.rs` and a test regenerates it. `schema/released.openrpc.json` is the compatibility floor: a test fails on any breaking change. The `api/` directory exists only in **herdr-app** and holds the TypeScript mod API (`api/herdr.d.ts`, `api/gpui-kit.d.ts`), not the core protocol.

## 3. Remote / SSH
- `hc machine add user@host [--install]`: the **local** core keeps one framed line per machine over `ssh -T` (or `--via <cmd>`), copies hc there if needed, and merges remote terminals as `box/t7` (`remote.rs`, `machines.rs`, `docs/machines.md`).
- Reconnect has backoff. `needs_login` retries after 2, 5, then every 10 minutes.
- `hc machine update box` updates the remote core and keeps its terminals.
- `machine.exec`, `file.read`, `file.write`, `file.edit` and `terminal.put` (chunked upload) work remotely.
- **Home** (`home/`, `docs/home-protocol.md`) is an alternative mesh: iroh QUIC over TLS 1.3 with X25519MLKEM768, an ML-DSA-65 CA, Ed25519 membership book, and invite codes.
- For Qursor, the simplest model is that the app spawns `ssh -T vps herdr-core connect` directly, so no local hc is needed. herdr-app's model instead uses a local hc plus `machine add`.

## 4. Security / auth
- `docs/security.md`: "There is no separate API password or per-client permission check. Other programs running as your account are part of the trust boundary." The socket directory is 0700 (`platform/unix.rs::private_dir`, `tighten_private_dir`). There is no `SO_PEERCRED` check anywhere (grep).
- The Windows pipe ACL allows the current user and SYSTEM, with an integrity label.
- Over SSH, authentication is SSH's job; "Core does not add another encryption layer or authenticate a remote user itself".
- Sessions (`HC_SESSION`) are not a security boundary. State (screens, history) is stored unencrypted in `~/.local/state/herdr-core/<session>/`.
- Updates trust HTTPS to `releases.herdr.dev` plus a SHA-256 manifest; there is no independent signature (macOS bundles are codesign-checked).
- Anyone who can connect to the socket can run anything as that user.
- herdr-core has **no telemetry** (grep). herdr-app does: `herdr-app/src/telemetry.rs`, daily anonymous report, **on by default**, opt-out via settings, `DO_NOT_TRACK` or `HERDR_TELEMETRY=0`.

## 5. Platforms
- **Windows**: ConPTY loaded from a **bundled `conpty\conpty.dll`** next to hc, because "Windows' own drops answers" (`platform/windows_pty.rs:29-38`, `scripts/fetch-conpty.ps1`). Named pipes and job objects; x86_64 only.
- **Linux ARM64**: yes. `.github/workflows/release.yml` builds `aarch64-unknown-linux-musl` on `ubuntu-22.04-arm`; Linux builds are static musl.
- Release targets: linux x86_64/aarch64, macOS x86_64/aarch64, windows x86_64.

## 6. License
- Every crate is **Apache-2.0** (workspace `license = "Apache-2.0"`, inherited by `herdr-core` and `ghostty-vt`); the root LICENSE is the standard Apache 2.0 text.
- `vendor/ghostty` is **MIT** (Mitchell Hashimoto, Ghostty contributors).
- `deny.toml` allows only permissive licenses (Apache, MIT, BSD, ISC, Zlib, Unicode, Unlicense; CDLA-Permissive-2.0 for webpki roots).
- `crates/herdr-core/THIRD-PARTY-NOTICES` and `hc --licenses` carry the notices.
- herdr-app is Apache-2.0 too. It vendors GPUI (Apache) and a font under CC-BY-SA-3.0 (the "win98" mod).
- No CLA, no DCO, no trademark policy file. Apache §6 does not grant use of the "Herdr" name.
- **Verdict: clean, permissive, usable commercially.** Keep NOTICE/LICENSE texts and do not use the Herdr name or branding.

## 7. Maturity, stability and versioning
- herdr-core: **259 commits, 32 contributors**. Ogulcan Celik wrote 203, the next contributor 6. Public history starts **2026-10-23** with a 34k-line "initial commit" at v0.1.10, so it was developed privately before that.
- **14 releases in 6 weeks** (v0.1.10 to v0.1.23, roughly every 3-5 days).
- herdr-app: 725 commits, 128 contributors (504 by the maintainer), v0.1.4 to v0.1.20 since 2026-10-23.
- The predecessor, Herdr 1 (`github.com/herdrdev/herdr`, Apache-2.0, v0.9.5, a TUI multiplexer), is public. Rule in AGENTS.md: "Do not copy from Herdr 1".
- Stability statement (`schema/README.md`): "Status: preview (protocol generation 1, version 0.x). The API only grows", enforced by `released.openrpc.json`. A break requires a new generation.
- There is **no stability promise for the Rust library**.
- In effect a single maintainer ("Only Can releases"); changes the app asks of core "go through Can".

## 8. Library or binary?
- `lib.rs` exposes `pub mod`s (`cli`, `client`, `server`, `holder`, `wire`, `runtime`, …), but `publish = false`. `herdr-core` does not exist on crates.io (the crates.io `herdr` 0.1.0 is an unrelated old placeholder of `ogulcancelik/herdr`).
- The core re-execs its own executable for `serve` and `hold` (`client::spawn_detached`). A host binary embedding it would have to dispatch those subcommands and still run holders as separate processes.
- The build needs Zig 0.16 plus network fetches of Zig packages.
- In practice it is **a binary with a JSON-RPC API**, not a library.

## 9. herdr-app (the reference client)
- A native **GPUI** (Zed's UI toolkit, vendored `gpui-pre*`) Rust desktop app, about 130k lines.
- Its own terminal rendering uses libghostty-vt (`crates/ghostty-sys`).
- A `herdr-shell` crate embeds QuickJS-JIT for **mods** in JS/TS (`defaults/mods/*`, API locked in `api/`).
- It talks to core only through `hc connect` (`src/hc.rs`): framed mode, `GENERATION = 1`, and a minimum core version from `distribution/core-version` (0.1.11).
- Required methods (`USES`): `terminal.run`, `terminal.list`, `terminal.kill`, `terminal.label`, `terminal.attach`, `terminal.keep`, `doc.get`, `doc.set`, `events.subscribe`.
- Layouts are core documents; terminals carry `herdr.*` labels so it ignores other clients' terminals.
- Closing the window leaves terminals running; closing a pane kills its terminal.
- **This is the template for a Qursor client.** Qursor's Rust side would implement the ~300-line framing in `hc.rs` (or spawn `ssh … herdr-core connect`) and map channels to xterm.js.

## 10. Integration modes

| mode | supported by the code? | evidence / notes |
|---|---|---|
| **A. External daemon controlled by Qursor** | **Yes, the designed path.** | Public versioned OpenRPC API, "Build your own client" in the README, `hc connect` stdio bridge, herdr-app is exactly this. Remote: `ssh -T vps herdr-core connect`. Survives the app closing (systemd-run transient services plus linger, holders). Costs: Qursor's `qursor-core` PTY ownership would be duplicated or replaced; status needs OSC 7501 emitters; reboot gives a shell or OSC 7577 resume, not the agent. |
| B. Embedded Rust library | **No (not supported).** | `publish = false`, not on crates.io, no Rust API stability, self-re-exec architecture (`serve`/`hold`), Zig build step. |
| C. Vendored | Legally fine, practically heavy. | Apache-2.0 plus MIT Ghostty. About 57k lines, Zig 0.16 toolchain, iroh/aws-lc stack; upstream ships every few days. You would vendor a binary you run as in A, so you gain little over pinning a release. |
| D. Fork | Legally fine. | Single-maintainer upstream, fast churn, "Fresh code" policy; a fork loses `hc update` and Home compatibility. Only worth it to strip Home/iroh. |
| E. Reference only | **Yes, high value.** | Copy the ideas: holder/core split with adopt-on-restart (`holder.rs`, `runtime/holders.rs`); per-build holders with DRAIN; framed protocol with per-channel credit and repaint-on-overflow (`wire.rs`); `systemd-run --user`, `KillMode=process`, linger (`platform/systemd.rs`); HUP/TERM/KILL escalation and cleanup tokens (`sweep.rs`); last-active-viewer sizing; OSC 7501 status and 7577 resume; docs-with-version for UI state. |

**Recommendation**: A is the only mode the code supports end to end. Spike it with Qursor's Rust side talking framed JSON-RPC over `ssh -T vps herdr-core connect`. If owning the stack matters more (no telemetry, our own PTY host), take E and port the holder pattern into `qursor-core`.

## 11. Build and smoke attempt

Command:
```
cd ext/herdrdev__herdr-core
git submodule update --init --depth 1         # vendor/ghostty @1e5cdb86, OK (3 s)
# Zig 0.16: ziglang.org is 403 at the egress proxy; got it from PyPI instead:
pip download --no-deps 'ziglang==0.16.0'; unzip → tools/zig016/ziglang/zig (zig version → 0.16.0)
ZIG=…/tools/zig016/ziglang/zig CARGO_TARGET_DIR=…/scratchpad/target-herdr \
  cargo build --release --locked -p herdr-core
```

Result: **FAILED after 2m31s** in `ghostty-vt`'s build script, while Zig fetched libghostty-vt's package dependencies:
```
vendor/ghostty/build.zig.zon:45: error: HTTP response read failure: ConnectionResetByPeer
   .url = "https://github.com/jacobsandlund/uucode/archive/9d555245….tar.gz"
vendor/ghostty/pkg/translate-c/build.zig.zon:15: error: bad HTTP response code: '405 Method Not Allowed'
   .url = "https://codeberg.org/vancluever/translate-c/archive/4e879eb8….tar.gz"
zig build of libghostty-vt failed
```

The egress proxy refuses (403) `codeberg.org`, `deps.files.ghostty.org`, `codeload.github.com` / github.com archive tarballs, `ziglang.org` and `releases.herdr.dev` (the prebuilt binaries).
- `git clone` from github.com works, but commit `4e879eb8` of translate-c exists only on Codeberg; `github.com/ziglang/translate-c` answers "not our ref".
- All Rust crates compiled. A type-check with the repo's own Zig stub passed:
  `ZIG=scripts/zig-stub.sh cargo check --release --locked -p herdr-core` (1m28s, rustc 1.97.0; CI pins 1.95).
- **No runnable binary was produced; the smoke test was not run.**

To unblock, allow `codeberg.org` and `deps.files.ghostty.org` (and `codeload.github.com`) for the Zig fetch, or allow `releases.herdr.dev` to download the static musl release. Then run this smoke (isolated; short socket path):
```
S=<scratch>/hc-smoke; mkdir -p $S/{home,state,config,run}
export HOME=$S/home XDG_STATE_HOME=$S/state XDG_CONFIG_HOME=$S/config XDG_RUNTIME_DIR=$S/run HC_SESSION=t
HC=<scratch>/target-herdr/release/herdr-core
$HC run --bg --name t1 bash        # autostarts core+holder (plain spawn: custom XDG_RUNTIME_DIR skips systemd)
$HC ls
$HC send t1 'echo hello-$((6*7))'  # paste + Enter
$HC keys t1 enter                  # named keys
$HC read t1 --lines 20
echo '{"jsonrpc":"2.0","id":1,"method":"terminal.list","params":{}}' | $HC connect   # raw protocol
$HC kill t1; $HC server stop
```
