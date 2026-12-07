#!/bin/sh
# Install qursor-core as a service on a Linux server, with herdr-core running
# its terminals (ADR-0131; docs/research/remote-runtime/12-deployment-strategy.md).
#
#   install.sh --version <X.Y.Z> [--port 47200]   download from the GitHub release
#   install.sh --core <path to qursor-core> --sha256 <hex> [--port 47200]
#   install.sh --status
#   install.sh --rollback
#
# Runs as the user who will own the sessions, never as root. Everything lives
# under that user's home:
#   ~/.local/lib/qursor/core/<sha12>/qursor-core   one folder per version
#   ~/.local/lib/qursor/core/current, previous     symlinks (rollback = swap)
#   ~/.local/lib/qursor/herdr/<version>/           pinned herdr-core + licence
#   ~/.local/share/qursor/                         data (database, vault, core.json)
#   ~/.config/systemd/user/qursor-core.service     the unit
# The core listens on 127.0.0.1 only; reach it through SSH (`host.connect`).
# Nothing here enables linger or touches system files: it says what to run.
# --version checks the binary against the release's SHA256SUMS: that catches a
# broken download, not a tampered release (both come from the same place, ADR-0135).
set -eu

HERDR_VERSION=0.1.23
HERDR_SHA_X86_64=c2779a183d8dae5183e08a3492b7fcb24e95d5da26386428365a884a9c02066d
HERDR_SHA_AARCH64=7ea2d4a3ed1d5b8b93331f72666aabf6e219dc73c1791a84ab4ff4a6ef93483d

LIB="$HOME/.local/lib/qursor"
DATA="$HOME/.local/share/qursor"
UNIT_DIR="$HOME/.config/systemd/user"
UNIT="$UNIT_DIR/qursor-core.service"

fail() { echo "install.sh: $*" >&2; exit 1; }
sha256() { sha256sum "$1" | cut -d' ' -f1; }
has_systemd() { command -v systemctl >/dev/null 2>&1 && systemctl --user show-environment >/dev/null 2>&1; }

[ "$(id -u)" -ne 0 ] || fail "run this as the user who owns the sessions, not root"
[ "$(uname -s)" = Linux ] || fail "Linux only"
case "$(uname -m)" in
	x86_64) target=linux-x86_64 ;;
	aarch64 | arm64) target=linux-aarch64 ;;
	*) target='' ;;
esac

status() {
	echo "core:     $(readlink "$LIB/core/current" 2>/dev/null || echo 'not installed')"
	echo "previous: $(readlink "$LIB/core/previous" 2>/dev/null || echo none)"
	echo "herdr:    $(ls "$LIB/herdr" 2>/dev/null | tr '\n' ' ')"
	if [ -f "$DATA/core/core.json" ]; then
		echo "record:   $DATA/core/core.json ($(stat -c %a "$DATA/core/core.json"))"
	else
		echo "record:   none (the core is not running)"
	fi
	if has_systemd; then
		systemctl --user --no-pager status qursor-core.service || true
		echo "linger:   $(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || echo unknown)"
	fi
}

restart() {
	if has_systemd; then
		systemctl --user daemon-reload
		systemctl --user enable qursor-core.service >/dev/null
		systemctl --user restart qursor-core.service
	else
		echo "no systemd user instance: start it yourself with"
		echo "  $(exec_line)"
	fi
}

exec_line() {
	echo "$LIB/core/current/qursor-core --data-dir $DATA --service --port $PORT --herdr $LIB/herdr/$HERDR_VERSION/herdr-core"
}

install_herdr() {
	[ -n "$target" ] || fail "no herdr-core build for $(uname -m)"
	case "$target" in
		linux-x86_64) want=$HERDR_SHA_X86_64 ;;
		*) want=$HERDR_SHA_AARCH64 ;;
	esac
	dest="$LIB/herdr/$HERDR_VERSION"
	[ -x "$dest/herdr-core" ] && return 0
	tmp=$(mktemp -d)
	# HERDR_TARBALL: a copy downloaded beforehand, for a server with no web access.
	if [ -n "${HERDR_TARBALL:-}" ]; then
		cp "$HERDR_TARBALL" "$tmp/herdr.tar.gz"
	else
		command -v curl >/dev/null 2>&1 || fail "curl is needed to download herdr-core"
		# The plain URL: no download-counting query string.
		curl -fsSL "https://releases.herdr.dev/core/$HERDR_VERSION/herdr-core-$target.tar.gz" \
			-o "$tmp/herdr.tar.gz" || fail "could not download herdr-core $HERDR_VERSION"
	fi
	[ "$(sha256 "$tmp/herdr.tar.gz")" = "$want" ] || fail "herdr-core checksum mismatch: not installed"
	tar -xzf "$tmp/herdr.tar.gz" -C "$tmp"
	found=$(find "$tmp" -type f -name herdr-core | head -n 1)
	[ -n "$found" ] || fail "no herdr-core in the archive"
	mkdir -p "$dest"
	cp "$found" "$dest/herdr-core"
	chmod 755 "$dest/herdr-core"
	# Apache-2.0: the licence and notices ship with the binary.
	for f in LICENSE THIRD-PARTY-NOTICES; do
		n=$(find "$tmp" -type f -name "$f" | head -n 1)
		[ -n "$n" ] && cp "$n" "$dest/$f"
	done
	rm -rf "$tmp"
}

write_unit() {
	mkdir -p "$UNIT_DIR"
	cat >"$UNIT" <<EOF
[Unit]
Description=Qursor core (sessions, policies and tools; terminals in herdr-core)

[Service]
ExecStart=$(exec_line)
Restart=on-failure
# Only the core stops on a restart or an update: herdr-core and its terminals stay.
KillMode=process

[Install]
WantedBy=default.target
EOF
}

PORT=47200
CORE='' WANT='' VERSION=''
case "${1:-}" in
	--status) status; exit 0 ;;
	--rollback)
		prev=$(readlink "$LIB/core/previous" 2>/dev/null) || fail "no previous version to go back to"
		cur=$(readlink "$LIB/core/current")
		ln -sfn "$prev" "$LIB/core/current"
		ln -sfn "$cur" "$LIB/core/previous"
		PORT=$(sed -n 's/.*--port \([0-9]*\).*/\1/p' "$UNIT" 2>/dev/null || echo 47200)
		restart
		echo "rolled back to $prev"
		exit 0
		;;
esac
while [ $# -gt 0 ]; do
	case "$1" in
		--core) CORE=$2; shift 2 ;;
		--sha256) WANT=$2; shift 2 ;;
		--version) VERSION=${2#v}; shift 2 ;;
		--port) PORT=$2; shift 2 ;;
		*) fail "unknown argument $1" ;;
	esac
done
if [ -n "$VERSION" ]; then
	[ -n "$target" ] || fail "no qursor-core build for $(uname -m)"
	command -v curl >/dev/null 2>&1 || fail "curl is needed to download qursor-core"
	dl=$(mktemp -d)
	trap 'rm -rf "$dl"' EXIT
	url="https://github.com/qursor-it/qursor-ide/releases/download/v$VERSION"
	curl -fsSL --proto '=https' "$url/SHA256SUMS" -o "$dl/SHA256SUMS" &&
		curl -fsSL --proto '=https' "$url/qursor-core-$target" -o "$dl/qursor-core" ||
		fail "could not download qursor-core $VERSION from $url"
	CORE="$dl/qursor-core"
	[ -n "$WANT" ] || WANT=$(awk -v n="qursor-core-$target" '$2==n{print $1}' "$dl/SHA256SUMS")
	[ -n "$WANT" ] || fail "no qursor-core-$target in the release's SHA256SUMS"
fi
[ -n "$CORE" ] && [ -f "$CORE" ] || fail "--version <X.Y.Z>, or --core <path to the qursor-core binary> is required"
[ -n "$WANT" ] || fail "--sha256 <the binary's SHA-256> is required"
[ "$(sha256 "$CORE")" = "$WANT" ] || fail "qursor-core checksum mismatch: not installed"

install_herdr
ver=$(echo "$WANT" | cut -c1-12)
mkdir -p "$LIB/core/$ver"
cp "$CORE" "$LIB/core/$ver/qursor-core"
chmod 755 "$LIB/core/$ver/qursor-core"
cur=$(readlink "$LIB/core/current" 2>/dev/null || true)
if [ -n "$cur" ] && [ "$cur" != "$LIB/core/$ver" ]; then
	ln -sfn "$cur" "$LIB/core/previous"
fi
ln -sfn "$LIB/core/$ver" "$LIB/core/current"
mkdir -p "$DATA"
write_unit
restart
echo "installed qursor-core $ver with herdr-core $HERDR_VERSION on 127.0.0.1:$PORT"
if has_systemd && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null)" != yes ]; then
	echo "sessions stop at your last logout until an administrator runs:"
	echo "  sudo loginctl enable-linger $(id -un)"
fi
