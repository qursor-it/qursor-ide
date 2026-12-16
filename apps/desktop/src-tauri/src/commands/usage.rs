//! The usage monitor's read side.

use std::path::PathBuf;

use rusqlite::OptionalExtension;
use tauri::State;
use zeroize::Zeroizing;

use crate::agents;
use crate::commands::sessions::transcript_path;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::{PlanItem, ProviderUsage, SessionUsage};
use crate::platform::taskbar_widget::config::WidgetConfig;
use crate::services::session_plan;
use crate::services::usage::mcp::{GoKeyUpdate, GoReport};
use crate::services::usage::session_cost;
use crate::state::AppState;

#[tauri::command]
pub fn refresh_usage(refresh: State<'_, crate::services::usage::poller::Refresh>) -> bool {
	refresh.request()
}

/// The latest known limits per profile, with any window that has passed its
/// reset already shown as reset.
#[tauri::command]
pub fn get_usage(state: State<'_, AppState>) -> AppResult<Vec<ProviderUsage>> {
	Ok(state.usage.snapshot(crate::services::usage::now_ms()))
}

/// Which credential source is configured. The key stays in the core, which
/// owns the vault (docs/superpowers/specs/2026-11-26-local-core-design.md §5a).
#[tauri::command]
pub async fn open_code_go_key_source(state: State<'_, AppState>) -> AppResult<GoKeyUpdate> {
	go_report(&state, "usage.go", serde_json::Value::Null).await
}

#[tauri::command]
pub async fn set_open_code_go_key(
	state: State<'_, AppState>,
	key: Option<String>,
) -> AppResult<GoKeyUpdate> {
	let key = key.map(Zeroizing::new);
	go_report(&state, "usage.setGoKey", serde_json::json!({ "key": key.as_deref() })).await
}

/// Ask the core about the Go key, and put the reading it reports in this
/// app's usage store, where the panel and the taskbar widget read it.
async fn go_report(
	state: &AppState,
	method: &str,
	params: serde_json::Value,
) -> AppResult<GoKeyUpdate> {
	let link = state.core.link().await?;
	let reply =
		link.request(method, params).await.map_err(|e| AppError::Process(format!("{e:#}")))?;
	let report: GoReport =
		serde_json::from_value(reply).map_err(|e| AppError::Process(e.to_string()))?;
	state.usage.put_go(report.usage);
	Ok(GoKeyUpdate { source: report.source, status: report.status })
}

/// How the taskbar widget is laid out, or the defaults when nothing was saved.
#[tauri::command]
pub fn get_taskbar_widget_config(state: State<'_, AppState>) -> AppResult<WidgetConfig> {
	Ok(state.taskbar_widget.config())
}

/// Save the widget's layout and redraw the running widget with it. Values out of
/// range are brought into it rather than refused: the position and size also
/// come from dragging, so the file is never the renderer's alone.
#[tauri::command]
pub fn set_taskbar_widget_config(
	state: State<'_, AppState>,
	config: WidgetConfig,
) -> AppResult<()> {
	state.taskbar_widget.set_config(config);
	Ok(())
}

/// Tokens and estimated list-price cost of one session, from its transcript.
/// `None` when the session is unknown or its transcript is gone.
#[tauri::command]
pub async fn session_usage(
	state: State<'_, AppState>,
	session_id: String,
) -> AppResult<Option<SessionUsage>> {
	let db = state.db.clone();
	let claude_dir = state.claude_dir.clone();
	crate::commands::off_main(move || {
		let Some((path, agent)) = transcript_of(&db, &claude_dir, &session_id)? else {
			return Ok(None);
		};
		let mut usage = if agent == agents::CODEX {
			session_cost::codex(&path)
		} else {
			session_cost::claude(&path)
		};
		usage.session_id = session_id;
		Ok(Some(usage))
	})
	.await
}

/// The agent's latest plan for one session (F40): Claude's `TodoWrite` list.
/// `None` for an unknown session, a missing transcript, a Codex session, or a
/// session that never wrote a plan.
#[tauri::command]
pub async fn session_plan(
	state: State<'_, AppState>,
	session_id: String,
) -> AppResult<Option<Vec<PlanItem>>> {
	let db = state.db.clone();
	let claude_dir = state.claude_dir.clone();
	crate::commands::off_main(move || {
		Ok(match transcript_of(&db, &claude_dir, &session_id)? {
			Some((path, agent)) if agent != agents::CODEX => session_plan::latest_plan(&path),
			_ => None,
		})
	})
	.await
}

/// A session's transcript file and the agent that wrote it, or `None` when the
/// session is unknown or its file is gone.
fn transcript_of(
	db: &Db,
	claude_dir: &std::path::Path,
	session_id: &str,
) -> AppResult<Option<(PathBuf, String)>> {
	let row = db.with(|conn| {
		conn.query_row(
			"SELECT d.key, s.subagent_of, s.transcript_path, pr.agent, pr.config_dir
			 FROM sessions s
			 JOIN discovered_projects d ON d.id = s.discovered_id
			 JOIN profiles pr ON pr.id = d.profile_id
			 WHERE s.id = ?1",
			[session_id],
			|r| {
				Ok((
					r.get::<_, String>(0)?,
					r.get::<_, Option<String>>(1)?,
					r.get::<_, Option<String>>(2)?,
					r.get::<_, String>(3)?,
					r.get::<_, String>(4)?,
				))
			},
		)
		.optional()
		.map_err(AppError::from)
	})?;
	let Some((key, parent, recorded, agent, config_dir)) = row else { return Ok(None) };
	if agent == agents::OPENCODE {
		return Ok(None);
	}
	let path = resolve_path(
		&config_dir,
		claude_dir,
		&key,
		parent.as_deref(),
		recorded.as_deref(),
		session_id,
	);
	Ok(path.is_file().then_some((path, agent)))
}

/// The transcript file. The recorded path first: a Codex rollout sits under a
/// date directory only the indexer knows. Claude's is derived from the store key
/// under the **profile's** config dir (the indexer reads each profile there),
/// falling back to the global Claude dir only when the profile has none.
fn resolve_path(
	config_dir: &str,
	fallback: &std::path::Path,
	key: &str,
	parent: Option<&str>,
	recorded: Option<&str>,
	session_id: &str,
) -> PathBuf {
	if let Some(p) = recorded {
		return PathBuf::from(p);
	}
	let dir = if config_dir.is_empty() { fallback } else { std::path::Path::new(config_dir) };
	transcript_path(dir, key, parent, session_id)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_session_under_a_second_profile_dir_resolves() {
		let global = tempfile::tempdir().unwrap();
		let second = tempfile::tempdir().unwrap();
		let dir = second.path().join("projects/-p");
		std::fs::create_dir_all(&dir).unwrap();
		std::fs::write(dir.join("s1.jsonl"), "").unwrap();
		let cfg = second.path().to_string_lossy().to_string();
		let path = resolve_path(&cfg, global.path(), "-p", None, None, "s1");
		assert!(path.is_file());
		// An empty profile dir falls back to the global one.
		let path = resolve_path("", global.path(), "-p", None, None, "s1");
		assert!(path.starts_with(global.path()));
	}
}
