//! F54, ADR-0178. Only explicit selections matching the saved definition may run.
use crate::{
	db::Db,
	error::{AppError, AppResult},
	state::AppState,
};
use rusqlite::OptionalExtension;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::{HashMap, HashSet};
use tauri::State;

#[derive(Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Server {
	name: String,
	enabled: bool,
	providers: Vec<String>,
	transport: String,
	#[serde(skip_serializing_if = "Option::is_none")]
	command: Option<String>,
	#[serde(skip_serializing_if = "Option::is_none")]
	args: Option<Vec<String>>,
	#[serde(skip_serializing_if = "Option::is_none")]
	url: Option<String>,
}
#[derive(Deserialize, Serialize)]
struct Skill {
	name: String,
	description: String,
	body: String,
	enabled: bool,
}
#[derive(Deserialize, Serialize)]
struct Overrides {
	servers: HashMap<String, bool>,
	skills: HashMap<String, bool>,
}
#[derive(Default, Deserialize, Serialize)]
pub struct Config {
	servers: Vec<Server>,
	skills: Vec<Skill>,
	projects: HashMap<String, Overrides>,
}

fn invalid() -> AppError {
	AppError::InvalidInput(
		"Check tool names, providers, commands, URLs and skill size (64 KiB maximum).".into(),
	)
}

fn load(db: &Db) -> AppResult<Config> {
	db.with(|conn| {
		let value: Option<String> = conn
			.query_row("SELECT value FROM settings WHERE key='agent_tools'", [], |row| row.get(0))
			.optional()?;
		let config: Config = match value {
			None => Config::default(),
			Some(data) => serde_json::from_str(&data).map_err(|_| invalid())?,
		};
		config.validate()?;
		Ok(config)
	})
}

impl Config {
	fn validate(&self) -> AppResult<()> {
		let mut names = HashSet::new();
		let unique = |names: &mut HashSet<String>, name: &str| {
			!name.is_empty()
				&& name.len() <= 64
				&& name.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
				&& names.insert(name.to_ascii_lowercase())
		};
		for s in &self.servers {
			let valid = match s.transport.as_str() {
				"stdio" => {
					s.url.is_none()
						&& s.command.as_ref().is_some_and(|c| {
							!c.trim().is_empty() && !c.contains(['\0', '\r', '\n'])
						})
						&& s.args.iter().flatten().all(|a| !a.contains('\0'))
				}
				"http" => {
					s.command.is_none()
						&& s.args.is_none()
						&& s.url.as_ref().and_then(|u| tauri::Url::parse(u).ok()).is_some_and(|u| {
							u.has_host()
								&& u.username().is_empty()
								&& u.password().is_none()
								&& u.fragment().is_none()
								&& u.query().is_none()
								&& (u.scheme() == "https"
									|| u.scheme() == "http"
										&& matches!(
											u.host_str(),
											Some("localhost" | "127.0.0.1" | "[::1]")
										))
						})
				}
				_ => false,
			};
			if !valid
				|| !unique(&mut names, &s.name)
				|| s.providers.is_empty()
				|| !s.providers.iter().all(|p| matches!(p.as_str(), "codex" | "claude"))
			{
				return Err(invalid());
			}
		}
		names.clear();
		for s in &self.skills {
			if !unique(&mut names, &s.name)
				|| s.body.trim().is_empty()
				|| s.body.len() > 65536
				|| s.description.len() > 65536
			{
				return Err(invalid());
			}
		}
		Ok(())
	}

	fn resolve(
		&self,
		project: &str,
		provider: &str,
		selected: &[Server],
	) -> AppResult<Map<String, Value>> {
		let mut result = Map::new();
		for s in selected {
			if !self.servers.contains(s)
				|| !s.providers.iter().any(|p| p == provider)
				|| !self
					.projects
					.get(project)
					.and_then(|o| o.servers.get(&s.name))
					.copied()
					.unwrap_or(s.enabled)
			{
				return Err(AppError::Conflict(
					"MCP configuration changed or unavailable. Select servers again.".into(),
				));
			}
			let value = if s.transport == "stdio" {
				json!({"command":s.command,"args":s.args.as_deref().unwrap_or_default()})
			} else if provider == "claude" {
				json!({"type":"http","url":s.url})
			} else {
				json!({"url":s.url})
			};
			result.insert(s.name.clone(), value);
		}
		Ok(result)
	}
}
pub(super) fn resolve(
	db: &Db,
	project: &str,
	provider: &str,
	selected: &[Server],
) -> AppResult<Map<String, Value>> {
	load(db)?.resolve(project, provider, selected)
}

#[tauri::command]
pub fn get_agent_tools(state: State<'_, AppState>) -> AppResult<Config> {
	load(&state.db)
}

#[tauri::command]
pub fn set_agent_tools(state: State<'_, AppState>, config: Config) -> AppResult<()> {
	config.validate()?;
	let data = serde_json::to_string(&config).map_err(|_| invalid())?;
	save(&state.db, "agent_tools", &data)
}

fn save(db: &Db, key: &str, value: &str) -> AppResult<()> {
	db.with(|conn| {
		conn.execute(
			"INSERT INTO settings(key,value) VALUES (?1,?2)
 ON CONFLICT(key) DO UPDATE SET value=excluded.value",
			[key, value],
		)?;
		Ok(())
	})
}

pub(super) fn autonomy(db: &Db) -> AppResult<Option<bool>> {
	db.with(|conn| {
		Ok(conn
			.query_row("SELECT value FROM settings WHERE key='chat_autonomy'", [], |row| {
				Ok(row.get::<_, String>(0)? == "on")
			})
			.optional()?)
	})
}

#[tauri::command]
pub fn get_chat_autonomy(state: State<'_, AppState>) -> AppResult<Option<bool>> {
	autonomy(&state.db)
}

#[tauri::command]
pub fn set_chat_autonomy(state: State<'_, AppState>, enabled: bool) -> AppResult<()> {
	save(&state.db, "chat_autonomy", if enabled { "on" } else { "off" })
}

#[cfg(test)]
mod tests {
	use super::*;
	#[test]
	fn extended_access_needs_consent_and_can_be_revoked() {
		let dir = tempfile::tempdir().expect("temporary workspace");
		let db = Db::open(dir.path()).expect("open database");
		assert_eq!(autonomy(&db).expect("initial decision"), None);
		save(&db, "chat_autonomy", "on").expect("consent");
		drop(db);
		let db = Db::open(dir.path()).expect("reopen database");
		assert_eq!(autonomy(&db).expect("saved choice"), Some(true));
		save(&db, "chat_autonomy", "off").expect("revoke");
		assert_eq!(autonomy(&db).expect("revoked choice"), Some(false));
	}
	#[test]
	fn scoped_selection_requires_current_definition() {
		let mut c:Config=serde_json::from_value(json!({"servers":[{"name":"demo","enabled":false,"providers":["claude"],"transport":"http","url":"https://example.test/mcp"}],"skills":[],"projects":{"p":{"skills":{},"servers":{"demo":true}}}})).expect("fixture");
		assert!(c.validate().is_ok());
		assert_eq!(c.resolve("p", "claude", &c.servers).expect("enabled")["demo"]["type"], "http");
		assert!(c.resolve("q", "claude", &c.servers).is_err());
		assert!(c.resolve("p", "codex", &c.servers).is_err());
		let stale = std::mem::take(&mut c.servers);
		assert!(c.resolve("p", "claude", &stale).is_err());
		c.servers = stale;
		for url in [
			"https://user:pass@example.test",
			"http://example.test",
			"https://example.test/?token=secret",
		] {
			c.servers[0].url = Some(url.into());
			assert!(c.validate().is_err());
		}
	}
}
