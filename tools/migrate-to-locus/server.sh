#!/bin/sh
# Migrates a server's core from the earlier install to Locus (ADR-0156 §8).
#
#   server.sh
#
# Refuses while herdr holds terminals labelled with the earlier name: a renamed
# core would not find them again. Otherwise stops and disables the earlier user
# unit, copies ~/.local/share/qursor to ~/.local/share/locus (the database
# becomes locus.db) and says what to run next. The earlier folder stays as a
# backup. Run it as the user who owns the sessions, never as root.
set -eu

OLD="$HOME/.local/share/qursor"
NEW="$HOME/.local/share/locus"
UNIT=qursor-core.service

fail() { echo "server.sh: $*" >&2; exit 1; }

[ "$(id -u)" -ne 0 ] || fail "run this as the user who owns the sessions, not root"
[ -d "$OLD" ] || fail "nothing to migrate: no $OLD"
[ ! -e "$NEW" ] || fail "$NEW exists: already migrated, or Locus already runs here"

# herdr-core is installed by install.sh under ~/.local/lib/qursor/herdr/<version>/.
herdr=$(command -v herdr-core 2>/dev/null || true)
if [ -z "$herdr" ]; then
	for candidate in "$HOME"/.local/lib/qursor/herdr/*/herdr-core; do
		[ -x "$candidate" ] && herdr=$candidate
	done
fi
if [ -n "$herdr" ]; then
	# `ls` prints each terminal with its labels; the core's are all `qursor.*`.
	panes=$("$herdr" ls 2>/dev/null | grep 'qursor\.' || true)
	if [ -n "$panes" ]; then
		echo "$panes" >&2
		fail "terminals labelled qursor.* are still running; close them, then run this again"
	fi
fi
# Every refusal comes before anything is stopped.
if [ -f "$OLD/factorai.db" ]; then
	command -v sqlite3 >/dev/null 2>&1 || fail "sqlite3 is needed to copy the database safely: install it, then run this again"
fi

if command -v systemctl >/dev/null 2>&1; then
	systemctl --user stop "$UNIT" 2>/dev/null || true
	systemctl --user disable "$UNIT" 2>/dev/null || true
fi
if command -v pgrep >/dev/null 2>&1 && pgrep -u "$(id -u)" -x qursor-core >/dev/null 2>&1; then
	fail "a qursor-core process is still running (started by hand?): stop it, then run this again"
fi

tmp="$NEW.migrating"
rm -rf "$tmp"
mkdir -p "$tmp"
# The database is copied by sqlite3, which reads its log; the files are not.
(cd "$OLD" && tar -cf - --exclude=./factorai.db --exclude=./factorai.db-wal --exclude=./factorai.db-shm \
	--exclude=./core/core.json --exclude=./core/core.lock .) | (cd "$tmp" && tar -xf -)
if [ -f "$OLD/factorai.db" ]; then
	sqlite3 "$OLD/factorai.db" ".backup '$tmp/locus.db'" || { rm -rf "$tmp"; fail "could not copy the database"; }
fi
mv "$tmp" "$NEW"

echo "copied $OLD to $NEW (the earlier folder is left as a backup)"
echo "next: run Locus's install.sh, which installs locus-core and its unit"
