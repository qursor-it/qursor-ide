//! OpenCode launch, per-session MCP registration and status (ADR-0118, ADR-0129).

use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde_json::{json, Map, Value};

use crate::error::{AppError, AppResult};
use crate::services::agent_tools::SERVER_NAME;
use crate::services::terminal::TerminalStatus;

pub const CONFIG_CONTENT_ENV: &str = "OPENCODE_CONFIG_CONTENT";
pub const TOOLS_TOKEN_ENV: &str = "QURSOR_OPENCODE_MCP_TOKEN";

/// Only 1.x is spawned today. [`plugin_file`] already has a 2.x adapter, but
/// the rest of the 2.x integration — its SQLite store and resume argv — is not
/// verified, so the Agents card keeps flagging other majors (ADR-0129).
pub fn supports_version(version: Option<&str>) -> bool {
	version.is_none_or(|version| version.starts_with("1."))
}

/// Which plugin API the detected CLI speaks. An unknown probe falls back to
/// 1.x, the version every release so far has been.
pub fn plugin_file(version: Option<&str>) -> &'static str {
	match version.and_then(|version| version.split('.').next()?.parse().ok()) {
		Some(2) => PLUGIN_V2_FILE,
		_ => PLUGIN_FILE,
	}
}

pub fn argv(resume: Option<&str>, initial_prompt: Option<&str>) -> Vec<String> {
	let mut args = Vec::new();
	if let Some(id) = resume {
		args.push(format!("--session={id}"));
	}
	args.extend(
		initial_prompt
			.filter(|prompt| !prompt.is_empty())
			.map(|prompt| format!("--prompt={prompt}")),
	);
	args
}

pub fn launch_config(
	inherited: Option<&str>,
	port: Option<u16>,
	plugin: Option<&str>,
) -> AppResult<String> {
	let invalid =
		|| AppError::InvalidInput(format!("{CONFIG_CONTENT_ENV} must contain a JSON object"));
	let mut config: Map<String, Value> = match inherited.filter(|value| !value.trim().is_empty()) {
		Some(value) => serde_json::from_str(value).map_err(|_| invalid())?,
		None => Map::new(),
	};
	if let Some(plugin) = plugin {
		config
			.entry("plugin")
			.or_insert_with(|| json!([]))
			.as_array_mut()
			.ok_or_else(invalid)?
			.push(json!(plugin));
	}
	if let Some(port) = port {
		let servers = config.entry("mcp").or_insert_with(|| json!({}));
		let servers = servers.as_object_mut().ok_or_else(invalid)?;
		servers.insert(
			SERVER_NAME.into(),
			json!({
				"type": "remote",
				"url": format!("http://127.0.0.1:{port}/mcp"),
				"enabled": true,
				"oauth": false,
				"headers": { "Authorization": format!("Bearer {{env:{TOOLS_TOKEN_ENV}}}") },
			}),
		);
	}
	Ok(Value::Object(config).to_string())
}

pub fn is_session_id(id: &str) -> bool {
	id.strip_prefix("ses_").is_some_and(|suffix| {
		!suffix.is_empty()
			&& suffix.len() <= 64
			&& suffix.bytes().all(|b| b.is_ascii_alphanumeric())
	})
}

pub fn database_path(root: &Path) -> PathBuf {
	root.join("opencode").join("opencode.db")
}

fn open(root: &Path) -> rusqlite::Result<Connection> {
	open_database(&database_path(root))
}

fn open_database(path: &Path) -> rusqlite::Result<Connection> {
	let connection = Connection::open_with_flags(
		path,
		OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
	)?;
	connection.busy_timeout(Duration::from_millis(250))?;
	Ok(connection)
}

#[derive(Debug)]
pub struct SessionMeta {
	pub id: String,
	pub directory: String,
	pub title: String,
	pub created_at: i64,
	pub updated_at: i64,
}

pub fn sessions(root: &Path) -> rusqlite::Result<Vec<SessionMeta>> {
	let connection = open(root)?;
	// Early SQLite releases did not track archived sessions.
	let archived: bool = connection.query_row(
		"SELECT EXISTS(SELECT 1 FROM pragma_table_info('session') WHERE name = 'time_archived')",
		[],
		|r| r.get(0),
	)?;
	let sql = "SELECT id, directory, title, time_created, time_updated FROM session WHERE parent_id IS NULL";
	let mut stmt = connection
		.prepare(&format!("{sql}{}", if archived { " AND time_archived IS NULL" } else { "" }))?;
	let rows = stmt.query_map([], |r| {
		Ok(SessionMeta {
			id: r.get(0)?,
			directory: r.get(1)?,
			title: r.get(2)?,
			created_at: r.get(3)?,
			updated_at: r.get(4)?,
		})
	})?;
	rows.filter(|r| r.as_ref().is_err() || r.as_ref().is_ok_and(|r| is_session_id(&r.id))).collect()
}

/// Cheap change marker for the session table: how many rows, and the newest update.
pub fn stamp(root: &Path) -> rusqlite::Result<(i64, Option<i64>)> {
	open(root)?.query_row("SELECT COUNT(*), MAX(time_updated) FROM session", [], |r| {
		Ok((r.get(0)?, r.get(1)?))
	})
}

pub fn session_directory(root: &Path, id: &str) -> Option<String> {
	if !is_session_id(id) {
		return None;
	}
	open(root)
		.ok()?
		.query_row("SELECT directory FROM session WHERE id = ?1 AND parent_id IS NULL", [id], |r| {
			r.get(0)
		})
		.optional()
		.ok()
		.flatten()
}

/// A session's message parts after `after_rowid`, oldest first: each with the
/// role of its message and its `data` JSON, for a handoff (F53, ADR-0151).
/// `database` is [`database_path`]. Read-only, like [`sessions`]; a 2.x store
/// (one whose `session_message` has rows) is refused, as [`supports_version`]
/// refuses its CLI.
pub fn transcript_parts(
	database: &Path,
	session: &str,
	after_rowid: i64,
) -> rusqlite::Result<Vec<(String, Value)>> {
	let connection = open_v1(database)?;
	let mut stmt = connection.prepare(
		"SELECT json_extract(m.data, '$.role'), p.data
		 FROM part p JOIN message m ON m.id = p.message_id
		 WHERE p.session_id = ?1 AND p.rowid > ?2
		 ORDER BY m.id, p.id",
	)?;
	let rows = stmt.query_map(rusqlite::params![session, after_rowid], |r| {
		Ok((r.get::<_, Option<String>>(0)?, r.get::<_, String>(1)?))
	})?;
	let mut parts = Vec::new();
	for row in rows {
		let (role, data) = row?;
		// A part that is not JSON is skipped, as a transcript line is.
		if let Ok(data) = serde_json::from_str(&data) {
			parts.push((role.unwrap_or_default(), data));
		}
	}
	Ok(parts)
}

/// How far a session's transcript reaches: its newest part's rowid, 0 for none.
/// What a later delta starts after (ADR-0152).
pub fn position(database: &Path, session: &str) -> rusqlite::Result<i64> {
	open_v1(database)?.query_row(
		"SELECT COALESCE(MAX(rowid), 0) FROM part WHERE session_id = ?1",
		[session],
		|r| r.get(0),
	)
}

/// The 1.x tables, unless the store is 2.x. 1.18 creates the 2.x tables empty
/// and still writes `message` and `part`, so rows decide, not tables: a 2.x
/// store may keep its migrated 1.x tables, which stop changing (ADR-0154).
fn open_v1(database: &Path) -> rusqlite::Result<Connection> {
	let connection = open_database(database)?;
	let tables = |names: &str| -> rusqlite::Result<i64> {
		connection.query_row(
			&format!(
				"SELECT COUNT(*) FROM sqlite_master WHERE type = 'table' AND name IN ({names})"
			),
			[],
			|r| r.get(0),
		)
	};
	let v1 = tables("'message', 'part'")? == 2;
	let v2 = tables("'session_message'")? == 1;
	let v2_used = v2
		&& connection
			.query_row("SELECT EXISTS(SELECT 1 FROM session_message)", [], |r| r.get(0))?;
	let refuse = |why: &str| {
		Err(rusqlite::Error::SqliteFailure(
			rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_ERROR),
			Some(why.into()),
		))
	};
	if v2_used || (v2 && !v1) {
		return refuse("an OpenCode 2.x store, which Qursor does not read");
	}
	if !v1 {
		return refuse("an OpenCode store without its message tables");
	}
	Ok(connection)
}

pub const SESSION_SIGNAL_ENV: &str = "QURSOR_OPENCODE_SESSION_SIGNAL";
pub const STATUS_SIGNAL_ENV: &str = "QURSOR_OPENCODE_STATUS_SIGNAL";
pub const STATUS_SESSION_ENV: &str = "QURSOR_OPENCODE_STATUS_SESSION";

/// Wipe the signal folder left by a previous run and write the plugins once
/// (ADR-0122, ADR-0129).
pub fn prepare_signal_dir(dir: &Path) -> std::io::Result<()> {
	match std::fs::remove_dir_all(dir) {
		Err(e) if e.kind() != std::io::ErrorKind::NotFound => return Err(e),
		_ => {}
	}
	std::fs::create_dir_all(dir)?;
	std::fs::write(dir.join(PLUGIN_FILE), include_str!("opencode-session.mjs"))?;
	std::fs::write(dir.join(PLUGIN_V2_FILE), include_str!("opencode-session-v2.mjs"))
}

const PLUGIN_FILE: &str = "qursor-session.mjs";
const PLUGIN_V2_FILE: &str = "qursor-session-v2.mjs";

/// The first root session from this CLI process and its last status: files per
/// terminal in the app's signal folder, removed when the handle drops
/// (ADR-0122, ADR-0129).
pub struct SessionSignal {
	/// Present only for a session Qursor started provisionally: a resume already
	/// knows the id OpenCode owns and has nothing to adopt.
	id_path: Option<PathBuf>,
	status_path: PathBuf,
	pub plugin: url::Url,
}

impl SessionSignal {
	pub fn create(dir: &Path, version: Option<&str>, provisional: bool) -> std::io::Result<Self> {
		let stem = format!("session-{}", uuid::Uuid::new_v4());
		let plugin = url::Url::from_file_path(dir.join(plugin_file(version)))
			.map_err(|_| std::io::Error::other("invalid OpenCode plugin path"))?;
		Ok(Self {
			id_path: provisional.then(|| dir.join(&stem)),
			status_path: dir.join(format!("{stem}.status")),
			plugin,
		})
	}

	/// The file the plugin writes a new session's id to, when this spawn has one
	/// to adopt.
	pub fn path(&self) -> Option<&Path> {
		self.id_path.as_deref()
	}

	pub fn is_provisional(&self) -> bool {
		self.id_path.is_some()
	}

	pub fn status_path(&self) -> &Path {
		&self.status_path
	}

	pub fn read(&self) -> Option<String> {
		let id = std::fs::read_to_string(self.id_path.as_ref()?).ok()?;
		let id = id.trim();
		is_session_id(id).then(|| id.to_string())
	}

	/// The state the plugin last wrote. A missing file, or a word this release
	/// does not know, leaves the previous state alone.
	pub fn status(&self) -> Option<TerminalStatus> {
		let raw = std::fs::read_to_string(&self.status_path).ok()?;
		match raw.trim() {
			"working" => Some(TerminalStatus::Working),
			"waiting_input" => Some(TerminalStatus::WaitingInput),
			_ => None,
		}
	}
}

impl Drop for SessionSignal {
	fn drop(&mut self) {
		if let Some(path) = &self.id_path {
			let _ = std::fs::remove_file(path);
		}
		let _ = std::fs::remove_file(&self.status_path);
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_failed_version_probe_does_not_hide_a_resolved_binary() {
		assert!(supports_version(Some("1.18.30")));
		assert!(!supports_version(Some("2.0.0")));
		assert!(supports_version(None));
	}

	#[test]
	fn each_plugin_api_gets_its_own_file() {
		assert_eq!(plugin_file(Some("1.18.30")), PLUGIN_FILE);
		assert_eq!(plugin_file(Some("2.0.0")), PLUGIN_V2_FILE);
		assert_eq!(plugin_file(Some("garbage")), PLUGIN_FILE);
		assert_eq!(plugin_file(None), PLUGIN_FILE);
	}

	#[test]
	fn signal_files_live_in_one_folder_and_go_with_their_handle() {
		let tmp = tempfile::tempdir().expect("tmp");
		let dir = tmp.path().join("opencode");
		std::fs::create_dir_all(&dir).expect("dir");
		std::fs::write(dir.join("stale"), "x").expect("stale");
		prepare_signal_dir(&dir).expect("prepare");
		assert!(!dir.join("stale").exists());
		assert!(dir.join(PLUGIN_FILE).is_file());
		assert!(dir.join(PLUGIN_V2_FILE).is_file());
		let signal = SessionSignal::create(&dir, Some("1.18.30"), true).expect("signal");
		assert!(signal.is_provisional());
		assert!(signal.read().is_none());
		std::fs::write(signal.path().expect("id path"), "ses_abc123").expect("write");
		assert_eq!(signal.read().as_deref(), Some("ses_abc123"));
		let (id_path, status_path) =
			(signal.path().unwrap().to_path_buf(), signal.status_path().to_path_buf());
		drop(signal);
		assert!(!id_path.exists());
		assert!(!status_path.exists());
		assert!(dir.join(PLUGIN_FILE).is_file());
	}

	#[test]
	fn the_status_file_is_what_the_flusher_reads() {
		let tmp = tempfile::tempdir().expect("tmp");
		let signal = SessionSignal::create(tmp.path(), Some("1.18.30"), false).expect("signal");
		assert!(!signal.is_provisional());
		assert!(signal.read().is_none());
		assert!(signal.status().is_none());
		std::fs::write(signal.status_path(), "working").expect("status");
		assert_eq!(signal.status(), Some(TerminalStatus::Working));
		std::fs::write(signal.status_path(), "waiting_input\n").expect("status");
		assert_eq!(signal.status(), Some(TerminalStatus::WaitingInput));
		std::fs::write(signal.status_path(), "not a status").expect("status");
		assert!(signal.status().is_none());
	}

	#[test]
	fn first_message_is_one_argument_even_when_it_starts_with_a_dash() {
		assert_eq!(argv(None, Some("--review\nwith spaces")), ["--prompt=--review\nwith spaces"]);
		assert!(argv(None, None).is_empty());
	}

	#[test]
	fn tool_registration_keeps_other_inline_settings_and_references_the_token() {
		let inherited = r#"{"model":"opencode-go/model","plugin":["existing"],"mcp":{"other":{"type":"local","command":["test"]}}}"#;
		let config: Value = serde_json::from_str(
			&launch_config(Some(inherited), Some(1234), Some("file:///qursor.mjs"))
				.expect("config"),
		)
		.expect("JSON");
		assert_eq!(config["model"], "opencode-go/model");
		assert_eq!(config["plugin"], json!(["existing", "file:///qursor.mjs"]));
		assert_eq!(config["mcp"]["other"]["command"][0], "test");
		let qursor = &config["mcp"][SERVER_NAME];
		assert_eq!(qursor["url"], "http://127.0.0.1:1234/mcp");
		assert_eq!(qursor["headers"]["Authorization"], "Bearer {env:QURSOR_OPENCODE_MCP_TOKEN}");
		assert!(launch_config(Some("not JSON"), Some(1234), None).is_err());
	}
}
