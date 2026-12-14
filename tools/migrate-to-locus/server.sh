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

if command -v systemctl >/dev/null 2>&1; then
	systemctl --user stop "$UNIT" 2>/dev/null || true
	systemctl --user disable "$UNIT" 2>/dev/null || true
fi

tmp="$NEW.migrating"
rm -rf "$tmp"
mkdir -p "$tmp"
cp -a "$OLD/." "$tmp/"
rm -f "$tmp/core/core.json" "$tmp/core/core.lock"
if [ -f "$tmp/factorai.db" ]; then
	if command -v sqlite3 >/dev/null 2>&1; then
		sqlite3 "$tmp/factorai.db" 'PRAGMA wal_checkpoint(TRUNCATE);' >/dev/null
	elif [ -f "$tmp/factorai.db-wal" ]; then
		rm -rf "$tmp"
		fail "the database has a write-ahead log and sqlite3 is not installed: install it, then run this again"
	fi
	mv "$tmp/factorai.db" "$tmp/locus.db"
	rm -f "$tmp/factorai.db-wal" "$tmp/factorai.db-shm"
fi
mv "$tmp" "$NEW"

echo "copied $OLD to $NEW (the earlier folder is left as a backup)"
echo "next: run Locus's install.sh, which installs locus-core and its unit"
