//! Claude Code's transcript store: `~/.claude/projects/<encoded-path>/*.jsonl`.
//!
//! The path encoding used to *be* a project's identity in factorai. It isn't
//! any more — a project is a folder you added, keyed by a uuid — and the
//! encoding is what it always actually was: how one agent names its own
//! directories. Everything that needs to turn a folder into a transcript
//! directory comes through here.

use std::path::{Path, PathBuf};

use crate::agents::{Discovered, CLAUDE};
use crate::services::jsonl::EventIter;

/// Encode an absolute filesystem path into the directory name Claude Code uses
/// under `~/.claude/projects/`.
///
/// Rule: drop trailing separators, then replace **every character that is not
/// an ASCII letter or digit** with `-`, which is Claude Code's own
/// `replace(/[^a-zA-Z0-9]/g, "-")`. Native Windows keys strip the extended path
/// prefix first. Folding only the separators missed any folder with a space, a
/// `_`, a `~` (an 8.3 short name such as `BERNA~1`) or an accent: the probe
/// looked in a directory Claude never wrote, `--resume` became `--session-id`,
/// and every restore failed with "already in use".
/// Example: `/Users/alice/code/foo` becomes `-Users-alice-code-foo`, and
/// `/Users/alice/repo/.claude/worktrees/wt` becomes
/// `-Users-alice-repo--claude-worktrees-wt` — the `/.` before `claude` folds to
/// `--`. Claude Code encodes the dot as well as the slash; encoding only the
/// slash produces a name that exists for no path with a dot in it, so the
/// transcript probe misses every session run under a `.claude/worktrees`
/// checkout (F21) and `--resume` silently becomes `--session-id`, losing the
/// conversation.
pub fn encode_path(p: &Path) -> String {
	#[cfg(windows)]
	{
		let mut s = windows_cli_path(p);
		while (s.ends_with('/') || s.ends_with('\\'))
			&& !(s.len() == 3 && s.as_bytes().get(1) == Some(&b':'))
		{
			s.pop();
		}
		fold_to_store_key(&s)
	}
	#[cfg(not(windows))]
	{
		let mut s = p.to_string_lossy().to_string();
		while s.ends_with('/') {
			s.pop();
		}
		fold_to_store_key(&s)
	}
}

/// One `-` per UTF-16 code unit of anything but `[a-zA-Z0-9]`: the CLI's regex
/// runs over a JS string, so a character outside the BMP folds to two dashes.
fn fold_to_store_key(s: &str) -> String {
	let mut out = String::with_capacity(s.len());
	for c in s.chars() {
		if c.is_ascii_alphanumeric() {
			out.push(c);
		} else {
			out.extend(std::iter::repeat_n('-', c.len_utf16()));
		}
	}
	out
}

/// Claude's Windows store uses ordinary drive and UNC paths even when Rust's
/// canonicalizer gives us a long-path form. The project key is derived from the
/// path spelling the CLI receives, so strip only the Win32 extended prefix.
#[cfg(windows)]
fn windows_cli_path(path: &Path) -> String {
	let path = path.to_string_lossy();
	let lower = path.to_ascii_lowercase();
	if lower.starts_with(r"\\?\unc\") {
		format!(r"\\{}", &path[8..])
	} else if lower.starts_with(r"\\?\") {
		path[4..].to_string()
	} else {
		path.into_owned()
	}
}

/// Best-effort decode. Ambiguous when the original path contained a literal `-`
/// (`/foo-bar` and `/foo/bar` encode alike), which is why it is a last resort:
/// the authoritative answer is the `cwd` field Claude itself records in the
/// transcript, read by [`real_path_of`].
pub fn decode_candidates(encoded: &str) -> Vec<String> {
	#[cfg(windows)]
	{
		if encoded.as_bytes().first().is_some_and(u8::is_ascii_alphabetic)
			&& encoded.as_bytes().get(1) == Some(&b'-')
			&& encoded.as_bytes().get(2) == Some(&b'-')
		{
			let drive = &encoded[..1];
			let rest = encoded[3..].replace('-', "\\");
			vec![format!("{drive}:\\{rest}")]
		} else if let Some(rest) = encoded.strip_prefix("--") {
			vec![format!("\\\\{}", rest.replace('-', "\\"))]
		} else {
			let trimmed = encoded.trim_start_matches('-');
			vec![format!("\\{}", trimmed.replace('-', "\\"))]
		}
	}
	#[cfg(not(windows))]
	{
		let trimmed = encoded.trim_start_matches('-');
		let parts: Vec<&str> = trimmed.split('-').collect();
		// For most real paths (no embedded '-') the all-slashes form is correct. We
		// don't enumerate the full 2^n space — it's never that ambiguous in
		// practice, and `real_path_of` is the real fix.
		vec![format!("/{}", parts.join("/"))]
	}
}

/// Where Claude writes transcripts for work done in `real_path`.
///
/// This is the function ADR-0008's `--resume` / `--session-id` probe needs for
/// a folder Claude has never run in: there is no directory to look up, so the
/// path has to be derived from the folder itself.
pub fn transcript_dir(claude_dir: &Path, real_path: &Path) -> PathBuf {
	claude_dir.join("projects").join(encode_path(real_path))
}

/// The transcript file for one session in one folder.
pub fn transcript_path(claude_dir: &Path, real_path: &Path, session_id: &str) -> PathBuf {
	transcript_dir(claude_dir, real_path).join(format!("{session_id}.jsonl"))
}

/// The transcript file for one session, addressed by the store's own directory
/// name rather than by a folder. Used when reading a session we already have
/// indexed, where the key is recorded and exact.
pub fn transcript_path_by_key(claude_dir: &Path, key: &str, session_id: &str) -> PathBuf {
	claude_dir.join("projects").join(key).join(format!("{session_id}.jsonl"))
}

/// Whether any directory of the store holds a transcript for this session.
///
/// The probe that cannot go stale: it asks the store, not the index or a folder
/// we remember. Claude Code moves a live session's transcript into another
/// directory when the agent enters one of its own worktrees, and every recorded
/// location then names the directory it left. Session ids are uuids, so a file
/// with this name anywhere in the store is this session's.
pub fn transcript_exists_anywhere(claude_dir: &Path, session_id: &str) -> bool {
	find_transcript(claude_dir, session_id).is_some()
}

/// The transcript file for this session in whichever directory of the store
/// holds it: [`transcript_exists_anywhere`], with the path.
pub fn find_transcript(claude_dir: &Path, session_id: &str) -> Option<PathBuf> {
	let file = format!("{session_id}.jsonl");
	std::fs::read_dir(claude_dir.join("projects"))
		.ok()?
		.filter_map(Result::ok)
		.map(|d| d.path().join(&file))
		.find(|p| p.is_file())
}

/// The transcript file for a **sub-agent** run, which Claude Code nests inside
/// the directory of the session that spawned it:
/// `<store dir>/<parent session>/subagents/agent-*.jsonl`.
///
/// Same addressing as [`transcript_path_by_key`] otherwise — the key is
/// recorded, not re-encoded.
pub fn subagent_transcript_path(
	claude_dir: &Path,
	key: &str,
	parent_session_id: &str,
	session_id: &str,
) -> PathBuf {
	claude_dir
		.join("projects")
		.join(key)
		.join(parent_session_id)
		.join("subagents")
		.join(format!("{session_id}.jsonl"))
}

/// Every directory in Claude's store, with the folder each one describes.
///
/// Cheap by design: one `read_dir`, plus one partial file read per directory to
/// recover `cwd`. Nothing is parsed in full here — that only happens for
/// folders in the workspace.
pub fn discover(claude_dir: &Path) -> Vec<Discovered> {
	let projects_dir = claude_dir.join("projects");
	let Ok(rd) = std::fs::read_dir(&projects_dir) else {
		return Vec::new();
	};
	rd.filter_map(Result::ok)
		.filter(|e| e.file_type().map(|t| t.is_dir()).unwrap_or(false))
		.filter_map(|e| {
			let key = e.file_name().to_str()?.to_string();
			let real_path = real_path_of(&e.path());
			Some(Discovered { agent: CLAUDE, key, real_path })
		})
		.collect()
}

/// Resolve which folder a store directory describes, authoritatively.
///
/// Reads the `cwd` Claude recorded in the transcripts (Q4). Falls back to
/// decoding the directory name only when that fails and the decoded candidate
/// actually exists — a guess we can't confirm is worse than admitting we don't
/// know, because it would file sessions under a folder nobody worked in.
pub fn real_path_of(dir: &Path) -> Option<String> {
	let mut session_files: Vec<PathBuf> = std::fs::read_dir(dir)
		.ok()?
		.filter_map(Result::ok)
		.map(|e| e.path())
		.filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
		.collect();
	// Newest first: the most recent transcript is the one most likely to open
	// cleanly and to name a folder that still exists.
	session_files.sort_by_cached_key(|p| {
		std::cmp::Reverse(
			std::fs::metadata(p)
				.and_then(|m| m.modified())
				.ok()
				.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
				.map(|d| d.as_millis())
				.unwrap_or(0),
		)
	});
	if let Some(cwd) =
		session_files.iter().find_map(|p| EventIter::open(p).ok()?.find_map(|ev| ev.cwd))
	{
		return Some(normalize_recorded_path(&cwd));
	}
	let name = dir.file_name()?.to_str()?;
	decode_candidates(name)
		.into_iter()
		.find(|c| Path::new(c).is_dir())
		.map(|path| normalize_recorded_path(&path))
}

/// Keep transcript cwd values in the same ordinary drive or UNC form the
/// project picker stores when Rust or Claude supplies an extended path.
fn normalize_recorded_path(path: &str) -> String {
	#[cfg(windows)]
	{
		crate::agents::path_identity::display_path(path)
	}
	#[cfg(not(windows))]
	{
		path.to_string()
	}
}

/// Transcript count and last-modified time for a store directory, without
/// parsing anything. What the import list shows to answer "is this the one I
/// mean" — stat only, so the dialog opens instantly however large the store is.
pub fn dir_stats(dir: &Path) -> (i64, Option<i64>) {
	let Ok(rd) = std::fs::read_dir(dir) else {
		return (0, None);
	};
	let mut count = 0i64;
	let mut newest: Option<i64> = None;
	for entry in rd.filter_map(Result::ok) {
		let path = entry.path();
		if path.extension().is_none_or(|e| e != "jsonl") {
			continue;
		}
		count += 1;
		let mtime = entry
			.metadata()
			.and_then(|m| m.modified())
			.ok()
			.and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
			.map(|d| d.as_millis() as i64);
		if let Some(ms) = mtime {
			newest = Some(newest.map_or(ms, |n: i64| n.max(ms)));
		}
	}
	(count, newest)
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::path::PathBuf;

	#[test]
	fn encode_simple_path() {
		assert_eq!(encode_path(&PathBuf::from("/Users/alice/code/foo")), "-Users-alice-code-foo");
	}

	#[test]
	fn encode_drops_trailing_slash() {
		assert_eq!(encode_path(&PathBuf::from("/Users/alice/")), "-Users-alice");
	}

	#[test]
	fn encode_folds_the_dot_as_claude_does() {
		// Every worktree path runs through `.claude/worktrees/` (F21). Claude Code
		// encodes the dot as well as the slash, so `/.claude` becomes `--claude`.
		// Encoding only the slash produces a directory that exists for no such
		// path, and the transcript probe misses every worktree session.
		assert_eq!(
			encode_path(&PathBuf::from("/Users/alice/repo/.claude/worktrees/eng-1-a-b")),
			"-Users-alice-repo--claude-worktrees-eng-1-a-b"
		);
	}

	#[test]
	fn encode_folds_every_non_alphanumeric_as_claude_does() {
		// As the real store spells it: `C:\Users\Jane DOE` is `C--Users-Jane-DOE`.
		assert_eq!(
			encode_path(&PathBuf::from("/home/BERNA~1/my_proj (v2)/città/a😀b")),
			"-home-BERNA-1-my-proj--v2--citt--a--b"
		);
	}

	#[cfg(windows)]
	#[test]
	fn windows_short_names_and_spaces_fold_to_dashes() {
		assert_eq!(
			encode_path(Path::new(r"C:\Users\BERNA~1\Documents\My Repo")),
			"C--Users-BERNA-1-Documents-My-Repo"
		);
	}

	#[test]
	#[cfg(not(windows))]
	fn decode_simple_roundtrip() {
		assert_eq!(decode_candidates("-Users-alice-code-foo")[0], "/Users/alice/code/foo");
	}

	#[cfg(windows)]
	#[test]
	fn windows_drive_paths_encode_the_drive_and_worktree_components() {
		assert_eq!(
			encode_path(Path::new(r"C:\Users\alice\repo\.claude\worktrees\eng-1")),
			"C--Users-alice-repo--claude-worktrees-eng-1"
		);
		assert_eq!(encode_path(Path::new(r"\\?\C:\Users\alice\repo")), "C--Users-alice-repo");
		assert_eq!(decode_candidates("C--Users-alice-repo")[0], r"C:\Users\alice\repo");
	}

	#[cfg(windows)]
	#[test]
	fn windows_unc_paths_round_trip_as_a_best_effort_candidate() {
		assert_eq!(encode_path(Path::new(r"\\server\share\repo")), "--server-share-repo");
		assert_eq!(decode_candidates("--server-share-repo")[0], r"\\server\share\repo");
		assert_eq!(encode_path(Path::new(r"\\?\UNC\server\share\repo")), "--server-share-repo");
	}

	#[cfg(windows)]
	#[test]
	fn claude_recorded_cwd_is_simplified_to_drive_and_unc_paths() {
		assert_eq!(normalize_recorded_path(r"\\?\C:\Users\Alice\repo"), r"C:\Users\Alice\repo");
		assert_eq!(normalize_recorded_path(r"\\?\UNC\server\share\repo"), r"\\server\share\repo");
	}

	#[test]
	fn transcript_path_is_derived_from_the_folder() {
		let dir = PathBuf::from("/home/me/.claude");
		assert_eq!(
			transcript_path(&dir, &PathBuf::from("/home/me/code/foo"), "s1"),
			PathBuf::from("/home/me/.claude/projects/-home-me-code-foo/s1.jsonl")
		);
	}

	#[test]
	fn discover_reads_cwd_rather_than_the_directory_name() {
		let tmp = tempfile::tempdir().unwrap();
		let claude_dir = tmp.path();
		// A directory name that decodes wrong on purpose: the real folder has a
		// literal dash in it, so only the recorded `cwd` gets this right.
		let dir = claude_dir.join("projects").join("-home-me-my-repo");
		std::fs::create_dir_all(&dir).unwrap();
		std::fs::write(dir.join("s1.jsonl"), "{\"type\":\"user\",\"cwd\":\"/home/me/my-repo\"}\n")
			.unwrap();

		let found = discover(claude_dir);
		assert_eq!(found.len(), 1);
		assert_eq!(found[0].agent, CLAUDE);
		assert_eq!(found[0].key, "-home-me-my-repo");
		assert_eq!(found[0].real_path.as_deref(), Some("/home/me/my-repo"));
	}

	#[test]
	fn discover_admits_it_does_not_know() {
		let tmp = tempfile::tempdir().unwrap();
		let dir = tmp.path().join("projects").join("-nowhere-at-all");
		std::fs::create_dir_all(&dir).unwrap();

		let found = discover(tmp.path());
		assert_eq!(found.len(), 1);
		assert_eq!(found[0].real_path, None, "an unconfirmable guess is worse than no answer");
	}

	#[test]
	fn dir_stats_counts_transcripts_without_parsing() {
		let tmp = tempfile::tempdir().unwrap();
		let dir = tmp.path();
		std::fs::write(dir.join("a.jsonl"), "not even json\n").unwrap();
		std::fs::write(dir.join("b.jsonl"), "").unwrap();
		std::fs::write(dir.join("notes.txt"), "ignored").unwrap();

		let (count, newest) = dir_stats(dir);
		assert_eq!(count, 2);
		assert!(newest.is_some());
	}
}
