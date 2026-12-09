//! Reads and writes of a session's own rows that something outside the command
//! layer needs.
//!
//! Both callers are `TerminalManager`, and both exist for the same reason
//! `settings::claude_binary_override` does: the manager needs a database it
//! should not hold, so it takes callbacks and these are what they close over.
//! See its `session_cwd` and `session_worktree` fields.

use std::path::PathBuf;

use rusqlite::OptionalExtension;

use crate::db::Db;
use crate::error::AppResult;

/// The directories a session's transcript records it having run in, **newest
/// first** — its last `cwd` then its first. Usually the same path twice, hence
/// one entry; two when the agent moved into a worktree mid-session (F21).
///
/// **Swallows a read failure into `None`**, following
/// `settings::claude_binary_override`: this sits in front of a spawn, and a
/// database we cannot read has to mean "we know nothing about this session"
/// rather than "refuse to start it". The caller's own cwd is then used, which is
/// exactly the behaviour that predates this function.
///
/// `None` is also the ordinary answer for a session factorai just minted: there
/// is no transcript yet, so there is no row and nothing to recover.
pub fn recorded_cwds(db: &Db, session_id: &str) -> Vec<PathBuf> {
	let row: Option<(Option<String>, Option<String>)> = db
		.with(|conn| {
			Ok(conn
				.query_row(
					"SELECT last_cwd, cwd FROM sessions WHERE id = ?1",
					[session_id],
					|row| Ok((row.get(0)?, row.get(1)?)),
				)
				.ok())
		})
		.ok()
		.flatten();

	let Some((last, first)) = row else {
		return Vec::new();
	};
	// Newest first, and de-duplicated: the two are the same string for every
	// session that never moved, which is almost all of them.
	let mut out: Vec<PathBuf> = Vec::new();
	for candidate in [last, first].into_iter().flatten() {
		let path = PathBuf::from(candidate);
		if !out.contains(&path) {
			out.push(path);
		}
	}
	out
}

/// The store **directory name** the index recorded this session's transcript
/// under, if the indexer has seen it — `discovered_projects.key`.
///
/// This is the authoritative location: the key is the directory Claude actually
/// wrote to, recorded verbatim when the transcript was parsed, and never
/// re-derived from a cwd. It is what [`recorded_cwds`] cannot reconstruct once
/// the agent has `cd`'d into a subdirectory of the folder Claude keyed the store
/// by — `last_cwd` then encodes to a sibling directory that holds no transcript,
/// while the key still points where the file is.
///
/// **Swallows a read failure into `None`**, the same rule as [`recorded_cwds`]:
/// a database we cannot read means "we know nothing about this session", not
/// "refuse to act on it". `None` is also the ordinary answer for a freshly
/// minted session — no transcript, no row, no key.
pub fn recorded_key(db: &Db, session_id: &str) -> Option<String> {
	db.with(|conn| {
		Ok(conn
			.query_row(
				"SELECT d.key
				 FROM sessions s
				 JOIN discovered_projects d ON d.id = s.discovered_id
				 WHERE s.id = ?1",
				[session_id],
				|row| row.get::<_, String>(0),
			)
			.ok())
	})
	.ok()
	.flatten()
}

/// Record which checkout of its repository a session is working in (F21).
///
/// **Only the IDE bridge's signal path calls this**, after the path has been
/// validated against the repository's real worktree list — the table is a record
/// of what the agent said, and the validation is what makes it worth recording.
///
/// A failure is returned rather than swallowed, unlike the reads above: this one
/// is the durable half of a signal whose event is about to be emitted, and
/// emitting after a write that silently failed is how the renderer comes to show
/// a checkout the next reload disagrees with.
pub fn set_worktree(db: &Db, session_id: &str, path: &str, now_ms: i64) -> AppResult<()> {
	db.with(|conn| {
		conn.execute(
			"INSERT INTO session_worktrees(session_id, path, updated_at)
			 VALUES (?1, ?2, ?3)
			 ON CONFLICT(session_id) DO UPDATE SET path = excluded.path,
			                                       updated_at = excluded.updated_at",
			rusqlite::params![session_id, path, now_ms],
		)?;
		Ok(())
	})
}

/// A session took its agent's id (ADR-0062): the new id gets the checkout too.
/// Copied, not moved: the IDE bridge of the running PTY still answers under the
/// spawn id, and after a Claude `/clear` the old id is a listed conversation
/// that ran in that checkout.
pub fn adopt_worktree(db: &Db, provisional: &str, adopted: &str) -> AppResult<()> {
	db.with(|conn| {
		conn.execute(
			"INSERT OR REPLACE INTO session_worktrees(session_id, path, updated_at)
			 SELECT ?2, path, updated_at FROM session_worktrees WHERE session_id = ?1",
			rusqlite::params![provisional, adopted],
		)?;
		Ok(())
	})
}

/// Where a "Continue with…" session came from (F53, ADR-0150).
#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HandoffOrigin {
	pub from_session_id: String,
	pub from_agent: String,
	pub created_at: i64,
}

/// Record that `session_id` was handed over from `from_session_id`, whose
/// transcript was `from_bytes` long then.
pub fn record_handoff(
	db: &Db,
	session_id: &str,
	from_session_id: &str,
	from_agent: &str,
	from_bytes: u64,
	now_ms: i64,
) -> AppResult<()> {
	db.with(|conn| {
		conn.execute(
			"INSERT OR REPLACE INTO session_handoffs
			 (session_id, from_session_id, from_agent, from_bytes, created_at)
			 VALUES (?1, ?2, ?3, ?4, ?5)",
			rusqlite::params![
				session_id,
				from_session_id,
				from_agent,
				i64::try_from(from_bytes).unwrap_or(i64::MAX),
				now_ms
			],
		)?;
		Ok(())
	})
}

/// The handoff a session was started by, if any.
pub fn handoff_origin(db: &Db, session_id: &str) -> AppResult<Option<HandoffOrigin>> {
	db.with(|conn| {
		Ok(conn
			.query_row(
				"SELECT from_session_id, from_agent, created_at FROM session_handoffs
				 WHERE session_id = ?1",
				[session_id],
				|row| {
					Ok(HandoffOrigin {
						from_session_id: row.get(0)?,
						from_agent: row.get(1)?,
						created_at: row.get(2)?,
					})
				},
			)
			.optional()?)
	})
}

/// A handed-over session took its agent's id (ADR-0062): the origin moves to
/// it. A move, unlike [`adopt_worktree`]: the provisional id of a Codex or
/// OpenCode session names no conversation once adopted. The caller does not
/// call this for a Claude `/clear`, whose new conversation was handed nothing.
pub fn adopt_handoff(db: &Db, provisional: &str, adopted: &str) -> AppResult<()> {
	db.with(|conn| {
		conn.execute(
			"UPDATE OR REPLACE session_handoffs SET session_id = ?2 WHERE session_id = ?1",
			rusqlite::params![provisional, adopted],
		)?;
		Ok(())
	})
}

/// The title the index gave a session, if it has one.
pub fn title(db: &Db, session_id: &str) -> AppResult<Option<String>> {
	db.with(|conn| {
		Ok(conn
			.query_row("SELECT title FROM sessions WHERE id = ?1", [session_id], |row| {
				row.get::<_, Option<String>>(0)
			})
			.optional()?
			.flatten())
	})
}

/// The checkout recorded for a session, if any.
///
/// **Not re-validated here.** A row is a record, not a guarantee: the checkout it
/// names can be removed while the row survives, so the caller checks it against
/// git and falls back. Doing that inside this function would put a `git` call
/// behind what reads like a column read.
pub fn worktree(db: &Db, session_id: &str) -> Option<String> {
	db.with(|conn| {
		let path: Option<String> = conn
			.query_row(
				"SELECT path FROM session_worktrees WHERE session_id = ?1",
				[session_id],
				|row| row.get(0),
			)
			.ok();
		Ok(path)
	})
	.ok()
	.flatten()
}

#[cfg(test)]
mod tests {
	use super::*;
	use tempfile::TempDir;

	#[test]
	fn an_adopted_session_finds_its_checkout_and_the_old_id_keeps_it() {
		let tmp = TempDir::new().unwrap();
		let db = Db::open(&tmp.path().join("data")).expect("open db");
		set_worktree(&db, "s-spawn", "/repo/.claude/worktrees/wt", 1).unwrap();
		adopt_worktree(&db, "s-spawn", "s-agent").unwrap();
		assert_eq!(worktree(&db, "s-agent").as_deref(), Some("/repo/.claude/worktrees/wt"));
		assert_eq!(worktree(&db, "s-spawn").as_deref(), Some("/repo/.claude/worktrees/wt"));
		// No checkout recorded: nothing to carry.
		adopt_worktree(&db, "s-none", "s-other").unwrap();
		assert_eq!(worktree(&db, "s-other"), None);
	}

	#[test]
	fn a_handoff_origin_moves_to_the_adopted_id() {
		let tmp = TempDir::new().unwrap();
		let db = Db::open(&tmp.path().join("data")).expect("open db");
		assert_eq!(handoff_origin(&db, "s-spawn").unwrap(), None);
		record_handoff(&db, "s-spawn", "s-from", "claude", 42, 7).unwrap();
		adopt_handoff(&db, "s-spawn", "s-agent").unwrap();
		let want = HandoffOrigin {
			from_session_id: "s-from".into(),
			from_agent: "claude".into(),
			created_at: 7,
		};
		assert_eq!(handoff_origin(&db, "s-agent").unwrap(), Some(want));
		assert_eq!(handoff_origin(&db, "s-spawn").unwrap(), None);
		assert_eq!(title(&db, "s-agent").unwrap(), None);
	}
}
