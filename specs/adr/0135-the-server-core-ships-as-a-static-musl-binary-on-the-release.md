# ADR-0135 — The server core ships as a static musl binary on the release

**Status.** Accepted (2026-12-07). The owner chose the release tag and
SHA256SUMS; the build and upload details were decided by an independent review.

## Context

A server runs qursor-core as a user service (ADR-0131, ADR-0132), installed by
`scripts/server/install.sh`. The script took only a local binary
(`--core <path> --sha256 <hex>`), so a person had to build the core and copy it.
A glibc build from a current runner needs glibc 2.39, which excludes Debian 12,
Ubuntu 22.04 and RHEL 9. herdr-core, which the script already installs, is a
static musl binary.

## Decision

1. **Same tag, same release.** A new workflow, `linux-core-release.yml`, runs on
   `v*` tags. It builds `qursor-core-linux-x86_64` and
   `qursor-core-linux-aarch64` and uploads them, with a GNU `sha256sum` file
   `SHA256SUMS`, to the release that the Windows workflow creates.
2. **Static musl, native runners.** Each architecture builds on its own runner
   (`ubuntu-24.04`, `ubuntu-24.04-arm`) for `<arch>-unknown-linux-musl`, with
   `musl-gcc` for the C code. A step fails the build if the binary is not static.
3. **Wait, do not create.** The upload job waits for the release to exist, up to
   60 minutes, then uploads with `--clobber`. Creating the release here would
   race tauri-action (ADR-0014). No release means the Windows job failed, and
   this job fails too.
4. **`install.sh --version <X.Y.Z>`** downloads the binary and `SHA256SUMS` from
   that release over HTTPS and checks the hash. `--sha256` still overrides the
   expected hash, and `--core` still installs a local binary. There is no
   "latest": the core must match the app's version.
5. **No signing key.** `SHA256SUMS` from the same release catches a broken
   download, not a tampered release. Authenticity rests on GitHub, TLS and write
   access to the repository, as the script itself and the Windows installer
   download already do. herdr-core keeps its hash fixed in the script, because
   it is a third party.

## Consequences

- One binary runs on any Linux of the two architectures, with no glibc floor.
- musl's allocator is slower under tokio; acceptable for the core's load.
- For a few minutes after a tag, the release exists without the Linux assets;
  `install.sh --version` then fails with a clear download error.
- The aarch64 job needs ARM runners on the repository's plan. Fallback if they
  are missing: `cargo zigbuild` on the x86_64 runner.
