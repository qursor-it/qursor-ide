//! F54, ADR-0167. The renderer owns the schema of the sanitized transcript.
use crate::{
	commands::off_main,
	db::Db,
	error::{AppError, AppResult},
	state::AppState,
};
use rusqlite::{params, TransactionBehavior};
use serde::{de::IgnoredAny, Deserialize, Serialize};
use tauri::State;

const CHAT_BYTES: usize = 16 * 1024 * 1024;
const TOTAL_BYTES: usize = 64 * 1024 * 1024;

#[derive(Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Conversation {
	id: String,
	project_id: String,
	title: String,
	updated_at: i64,
	data: String,
}

fn validate_id(id: &str) -> AppResult<()> {
	if id.trim().is_empty() || id.len() > 256 || id.contains('\0') {
		return Err(AppError::InvalidInput("Invalid chat or project id.".into()));
	}
	Ok(())
}

fn list(db: &Db) -> AppResult<Vec<Conversation>> {
	db.read(|c| {
		let mut stmt = c.prepare(
			"SELECT id,project_id,title,updated_at,data
			 FROM unified_chats ORDER BY updated_at DESC,id",
		)?;
		let rows = stmt.query_map([], |r| {
			Ok(Conversation {
				id: r.get(0)?,
				project_id: r.get(1)?,
				title: r.get(2)?,
				updated_at: r.get(3)?,
				data: r.get(4)?,
			})
		})?;
		Ok(rows.collect::<rusqlite::Result<_>>()?)
	})
}

fn save(db: &Db, chat: &Conversation, budget: usize) -> AppResult<()> {
	validate_id(&chat.id)?;
	validate_id(&chat.project_id)?;
	if chat.title.len() > 512
		|| chat.title.contains('\0')
		|| chat.updated_at < 0
		|| chat.updated_at > 9_007_199_254_740_991
	{
		return Err(AppError::InvalidInput("Invalid chat title or update time.".into()));
	}
	if chat.data.len() > CHAT_BYTES {
		return Err(AppError::InvalidInput("Conversation exceeds 16 MiB.".into()));
	}
	if !chat.data.trim_start().starts_with('{')
		|| serde_json::from_str::<IgnoredAny>(&chat.data).is_err()
	{
		return Err(AppError::InvalidInput("Invalid conversation data.".into()));
	}
	let bytes = chat.data.len() + chat.title.len() + chat.id.len() + chat.project_id.len();
	db.with_mut(|conn| {
		let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
		if !tx.query_row(
			"SELECT EXISTS(SELECT 1 FROM projects WHERE id=?1)",
			[&chat.project_id],
			|r| r.get::<_, bool>(0),
		)? {
			return Err(AppError::NotFound("Chat project is no longer available.".into()));
		}
		let others: usize = tx.query_row(
			"SELECT coalesce(sum(payload_bytes),0) FROM unified_chats WHERE id<>?1",
			[&chat.id],
			|r| r.get(0),
		)?;
		if others.saturating_add(bytes) > budget {
			return Err(AppError::Conflict(
				"Local chat storage is full. Delete a conversation to free space.".into(),
			));
		}
		let changed = tx.execute(
			"INSERT INTO unified_chats (id,project_id,title,updated_at,data,payload_bytes)
			VALUES (?1,?2,?3,?4,?5,?6)
			ON CONFLICT(id) DO UPDATE SET title=excluded.title,
				updated_at=excluded.updated_at,data=excluded.data,payload_bytes=excluded.payload_bytes
			WHERE unified_chats.project_id=excluded.project_id",
			params![chat.id, chat.project_id, chat.title, chat.updated_at, chat.data, bytes],
		)?;
		if changed == 0 {
			return Err(AppError::Conflict("Chat belongs to another project.".into()));
		}
		tx.commit()?;
		Ok(())
	})
}

fn delete(db: &Db, id: &str) -> AppResult<()> {
	validate_id(id)?;
	db.with(|c| {
		c.execute("DELETE FROM unified_chats WHERE id=?1", [id])?;
		Ok(())
	})
}

#[tauri::command]
pub async fn chat_list(state: State<'_, AppState>) -> AppResult<Vec<Conversation>> {
	let db = state.db.clone();
	off_main(move || list(&db)).await
}

#[tauri::command]
pub async fn chat_save(state: State<'_, AppState>, conversation: Conversation) -> AppResult<()> {
	let db = state.db.clone();
	off_main(move || save(&db, &conversation, TOTAL_BYTES)).await
}

#[tauri::command]
pub async fn chat_delete(state: State<'_, AppState>, id: String) -> AppResult<()> {
	let db = state.db.clone();
	off_main(move || delete(&db, &id)).await
}

#[cfg(test)]
mod tests {
	use super::*;

	fn project(db: &Db, dir: &std::path::Path) -> String {
		std::fs::create_dir(dir).expect("folder");
		crate::commands::projects::add_project_in(db, dir.to_str().expect("path"))
			.expect("project")
			.id
	}

	fn chat(id: &str, project: &str, at: i64) -> Conversation {
		Conversation {
			id: id.into(),
			project_id: project.into(),
			title: "Local chat".into(),
			updated_at: at,
			data: r#"{"messages":[]}"#.into(),
		}
	}
	#[test]
	#[ignore = "uses two subscription turns per provider, requires explicit live-test opt-in"]
	fn live_native_restart() -> anyhow::Result<()> {
		use super::super::{agents, profiles, run, Mode, Processes, Prompt, Provider, Selection};
		use anyhow::ensure;
		let agent = std::env::var("LOCUS_LIVE_RESUME_PROVIDER")?;
		let provider = match agent.as_str() {
			"codex" => Provider::Codex,
			"claude" => Provider::Claude,
			_ => anyhow::bail!("Choose codex or claude"),
		};
		let dir = tempfile::tempdir()?;
		let path = dir.path().join("data");
		let db = Db::open(&path)?;
		let desc = agents::descriptor(&agent).expect("agent");
		profiles::ensure_default_for(&db, desc.id, &agents::ambient_dir(desc))?;
		let id = project(&db, &dir.path().join("project"));
		let code = uuid::Uuid::new_v4().simple().to_string()[..10].to_owned();
		let ask = |db: Db, text: String, resume: Option<String>| -> anyhow::Result<_> {
			let pool = Processes::default();
			let mut ticket = pool.reserve(uuid::Uuid::new_v4().to_string())?;
			ticket.mode = Mode::Plan;
			let selection = Selection { provider, model: String::new(), effort: String::new() };
			let prompt = Prompt { compact: false, native: true, resume, text, images: vec![] };
			let (_, answer) = run(db, id.clone(), ticket, selection, Some(prompt), None)?;
			ensure!(pool.0.lock().is_empty(), "process still tracked");
			if let Some(usage) = answer.usage {
				eprintln!("Usage {}", serde_json::to_string(&usage)?);
			}
			Ok(answer)
		};
		let first = ask(
			db.clone(),
			format!("Remember the test word {code}. Reply only OK. No tools."),
			None,
		)?;
		let session = first.session_id.expect("confirmed session");
		let mut row = chat("live", &id, 1);
		row.data = serde_json::json!({"session":session}).to_string();
		save(&db, &row, TOTAL_BYTES)?;
		drop(db);
		let db = Db::open(&path)?;
		let state: serde_json::Value = serde_json::from_str(&list(&db)?[0].data)?;
		let saved = state["session"].as_str().expect("saved id").to_owned();
		let second = ask(
			db,
			"What test word did I ask you to remember? Reply only with the word. No tools.".into(),
			Some(saved),
		)?;
		ensure!(second.session_id.as_ref() == Some(&session), "different session");
		ensure!(second.text.contains(&code), "missing test word");
		Ok(())
	}

	#[test]
	fn persists_multiple_chats_and_preserves_ownership() {
		let dir = tempfile::tempdir().expect("temp");
		let path = dir.path().join("db");
		let db = Db::open(&path).expect("db");
		let first = project(&db, &dir.path().join("first"));
		let second = project(&db, &dir.path().join("second"));
		let mut a = chat("a", &first, 1);
		save(&db, &a, TOTAL_BYTES).expect("insert");
		save(&db, &chat("b", &first, 2), TOTAL_BYTES).expect("second");
		save(&db, &chat("c", &second, 2), TOTAL_BYTES).expect("third");
		assert!(save(&db, &chat("a", &second, 3), TOTAL_BYTES).is_err());
		a.updated_at = 4;
		a.data = r#"{"messages":["saved"]}"#.into();
		save(&db, &a, TOTAL_BYTES).expect("update");
		drop(db);
		let db = Db::open(&path).expect("reopen");
		let rows = list(&db).expect("list");
		assert_eq!(rows.iter().map(|r| r.id.as_str()).collect::<Vec<_>>(), ["a", "b", "c"]);
		assert_eq!(rows[0].data, a.data);
		delete(&db, "b").expect("delete");
		assert_eq!(list(&db).expect("list").len(), 2);
		crate::commands::projects::remove_project_in(&db, &first).expect("remove project");
		let rows = list(&db).expect("list");
		assert_eq!(rows.len(), 1);
		assert_eq!(rows[0].id, "c");
	}

	#[test]
	fn refuses_invalid_or_oversized_saves_without_evicting_anything() {
		let dir = tempfile::tempdir().expect("temp");
		let db = Db::open(&dir.path().join("db")).expect("db");
		let id = project(&db, &dir.path().join("first"));
		let mut a = chat("a", &id, 1);
		let budget = a.data.len() + a.title.len() + a.id.len() + id.len();
		save(&db, &a, budget).expect("first");
		save(&db, &a, budget).expect("replace in place");
		assert!(save(&db, &chat("b", &id, 2), budget).is_err());
		assert!(save(&db, &chat("temp", "folder-ephemeral", 1), TOTAL_BYTES).is_err());
		for invalid in ["[]", "{", "{secret}", "{} {}"] {
			a.data = invalid.into();
			assert!(save(&db, &a, TOTAL_BYTES).is_err());
		}
		a.data = format!(r#"{{"body":"{}"}}"#, "x".repeat(CHAT_BYTES));
		assert!(save(&db, &a, TOTAL_BYTES).is_err());
		let rows = list(&db).expect("list");
		assert_eq!(rows.len(), 1);
		assert_eq!(rows[0].data, r#"{"messages":[]}"#);
	}
}
