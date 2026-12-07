//! The workspace: the folders you added, and the acts of adding and removing
//! them. See specs/05-features.md F1 and ADR-0011.
//!
//! Nothing here writes `discovered_projects.agent`/`key`/`real_path` — those
//! belong to the scan. What these commands own is membership: which folders are
//! in the workspace and the `project_id` link that follows from it. Where a
//! project *sits* is `commands/sidebar.rs`'s business now (ADR-0025).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use tauri::State;

use crate::agents::{self, claude, codex, opencode};
use crate::commands::off_main;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::{ImportCandidate, Project};
use crate::state::AppState;
pub use qursor_core::services::workspace::{
	add_project_in, checkout_owners, list_projects_in, project_path, reconcile, CheckoutOwners,
};

#[tauri::command]
pub fn list_projects(state: State<'_, AppState>) -> AppResult<Vec<Project>> {
	state.db.read(list_projects_in)
}

/// Add a folder to the workspace, whether or not any agent has ever run in it.
///
/// Idempotent by canonical path: adding a folder that is already open returns
/// the row that is already there, so neither the picker nor the import dialog
/// can produce duplicates. That guarantee used to come from the shared path
/// encoding; it is now the `real_path` UNIQUE constraint doing the same job
/// without borrowing another program's naming scheme.
///
/// `display_name` is left alone on conflict, and the project keeps the sidebar
/// row it already has — re-adding a folder must not silently rename it or move
/// it back to the top.
#[tauri::command]
pub fn add_project(state: State<'_, AppState>, path: String) -> AppResult<Project> {
	let project = add_project_in(&state.db, &path)?;
	// Indexing is gated on the workspace, so a folder with history is unsearchable
	// until now. Scan it on a background thread: a store with thousands of turns
	// would otherwise block the command, and `indexer:progress` already exists to
	// say what's happening.
	let indexer = state.indexer.clone();
	let id = project.id.clone();
	std::thread::Builder::new()
		.name("index-added-project".into())
		.spawn(move || {
			if let Err(e) = indexer.scan_project(&id) {
				tracing::warn!(project = %id, error = %e, "indexing a newly added project failed");
			}
		})
		.expect("failed to spawn indexing thread");
	Ok(project)
}

/// Remove a folder from the workspace.
///
/// Nothing on disk is touched — ADR-0004 holds, the transcripts are still
/// Claude's. What goes is the membership row and, with it, this project's place
/// in the index: search is scoped to the workspace, so keeping the rows would
/// mean carrying an index no query can read. Adding the folder back re-parses
/// it, with progress, from the transcripts that never moved.
#[tauri::command]
pub fn remove_project(state: State<'_, AppState>, id: String) -> AppResult<()> {
	let had_opencode = state.db.read(|conn| {
		Ok(conn.query_row(
			"SELECT EXISTS (SELECT 1 FROM discovered_projects d JOIN profiles p ON p.id = d.profile_id
			 WHERE d.project_id = ?1 AND p.agent = ?2)",
			params![id, agents::OPENCODE],
			|r| r.get::<_, bool>(0),
		)?)
	})?;
	remove_project_in(&state.db, &id)?;
	if had_opencode {
		// Its sessions may now belong to an ancestor project (ADR-0123); only
		// OpenCode's store needs reading again, not every agent's.
		let indexer = state.indexer.clone();
		std::thread::spawn(move || {
			if let Err(e) = indexer.scan_opencode(true) {
				tracing::warn!(error = %e, "OpenCode relink after removing a project failed");
			}
		});
	}
	Ok(())
}

pub fn remove_project_in(db: &Db, id: &str) -> AppResult<()> {
	// Built before the transaction (PERF-08), without the project being removed.
	let mut owners = db.read(checkout_owners)?;
	owners.forget(id);
	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		// Order matters: `discovered_projects.project_id` is ON DELETE SET NULL,
		// so once the project row goes there is no way back to its sessions.
		tx.execute(
			"DELETE FROM messages WHERE session_id IN (
			   SELECT s.id FROM sessions s
			     JOIN discovered_projects d ON d.id = s.discovered_id
			    WHERE d.project_id = ?1)",
			params![id],
		)?;
		tx.execute(
			"DELETE FROM sessions WHERE discovered_id IN (
			   SELECT id FROM discovered_projects WHERE project_id = ?1)",
			params![id],
		)?;
		tx.execute("DELETE FROM projects WHERE id = ?1", params![id])?;
		// Directories this project owned are unlinked now; they may belong to
		// another project or, for OpenCode, to an ancestor folder (ADR-0123).
		reconcile(&tx, &owners)?;
		tx.commit()?;
		Ok(())
	})
}

/// Folders an agent has worked in, for the import dialog (F1).
///
/// Read straight from the store rather than from the index, because the index
/// only covers the workspace — the whole point of the dialog is to show you
/// what *isn't* in it yet.
///
/// Off the main thread (PERF-07): this reads every directory in the agent's
/// store twice — once to discover each one's folder, which parses transcripts
/// until one yields a `cwd`, and again for the per-directory counts.
#[tauri::command]
pub async fn list_import_candidates(
	state: State<'_, AppState>,
	agent: Option<String>,
) -> AppResult<Vec<ImportCandidate>> {
	// One agent's store per call (F1 § "Import"). Absent is Claude for compatibility.
	let agent = agent.as_deref().unwrap_or(agents::CLAUDE);
	let (agent, dir) = match agent {
		agents::CLAUDE => (agents::CLAUDE, state.claude_dir.clone()),
		agents::CODEX => {
			let desc = agents::descriptor(agents::CODEX)
				.ok_or_else(|| AppError::InvalidInput("unknown agent: codex".into()))?;
			(agents::CODEX, agents::ambient_dir(desc))
		}
		agents::OPENCODE => {
			let desc = agents::descriptor(agents::OPENCODE)
				.ok_or_else(|| AppError::InvalidInput("unknown agent: opencode".into()))?;
			let root = state
				.db
				.read(|conn| crate::services::profiles::default_for(conn, desc.id))?
				.map_or_else(
					|| agents::ambient_dir(desc),
					|profile| PathBuf::from(profile.config_dir),
				);
			(agents::OPENCODE, root)
		}
		other => return Err(AppError::InvalidInput(format!("unknown agent: {other}"))),
	};
	let open_paths: Vec<String> = state.db.read(|conn| {
		let mut stmt = conn.prepare("SELECT real_path FROM projects")?;
		let rows =
			stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
		Ok(rows)
	})?;

	off_main(move || import_candidates(agent, &dir, &open_paths)).await
}

/// The walk itself, so the command above is only the part that needs `State`.
pub fn import_candidates(
	agent: &str,
	store: &Path,
	open_paths: &[String],
) -> AppResult<Vec<ImportCandidate>> {
	let candidate =
		|key: String, real_path: String, (session_count, last_activity_at)| ImportCandidate {
			agent: agent.to_string(),
			key,
			display_name: agents::display_name_for_path(&real_path),
			missing: !Path::new(&real_path).is_dir(),
			already_open: open_paths.iter().any(|p| agents::path_identity::same(p, &real_path)),
			real_path,
			session_count,
			last_activity_at,
		};
	let mut out: Vec<ImportCandidate> = if agent == agents::CODEX {
		// Codex keys by the folder itself, so every folder is known.
		codex::folder_stats(store)
			.into_iter()
			.map(|(cwd, stats)| candidate(cwd.clone(), cwd, stats))
			.collect()
	} else if agent == agents::OPENCODE {
		if !opencode::database_path(store).is_file() {
			return Ok(Vec::new());
		}
		let mut folders = HashMap::new();
		for session in opencode::sessions(store)? {
			if !Path::new(&session.directory).is_absolute() {
				continue;
			}
			let directory = agents::path_identity::display_path(&session.directory);
			let (_, (count, last)) = folders
				.entry(agents::path_identity::key(&directory))
				.or_insert((directory, (0, Some(session.updated_at))));
			*count += 1;
			*last = (*last).max(Some(session.updated_at));
		}
		folders
			.into_iter()
			.map(|(key, (directory, stats))| candidate(key, directory, stats))
			.collect()
	} else {
		claude::discover(store)
			.into_iter()
			.filter_map(|d| {
				// A directory whose folder we could not identify has nothing to
				// import: the workspace is keyed by folder, and we don't know
				// which one this is. Listing it would offer an action that
				// cannot work.
				let real_path = d.real_path?;
				let stats = claude::dir_stats(&store.join("projects").join(&d.key));
				Some(candidate(d.key, real_path, stats))
			})
			.collect()
	};

	// Newest first, which is what "is this the one I mean" usually turns on.
	// Folders with no activity at all sort last rather than first.
	out.sort_by(|a, b| {
		b.last_activity_at
			.cmp(&a.last_activity_at)
			.then_with(|| a.display_name.cmp(&b.display_name))
	});
	Ok(out)
}

#[tauri::command]
pub fn resolve_project_path(state: State<'_, AppState>, id: String) -> AppResult<Option<String>> {
	state.db.with(|conn| {
		Ok(conn
			.query_row("SELECT real_path FROM projects WHERE id = ?1", params![id], |row| {
				row.get::<_, String>(0)
			})
			.optional()?)
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	const CODEX_FIXTURE: &str =
		concat!(env!("CARGO_MANIFEST_DIR"), "/../../../tests/fixtures/codex");

	#[test]
	fn codex_candidates_are_keyed_by_folder_and_marked_when_open() {
		let store = Path::new(CODEX_FIXTURE);
		let rows = import_candidates(agents::CODEX, store, &[]).unwrap();
		assert_eq!(rows.len(), 1, "{rows:?}");
		assert_eq!(rows[0].agent, "codex");
		assert_eq!(rows[0].key, "/home/alice/code/pong");
		assert_eq!(rows[0].display_name, "pong");
		assert_eq!(rows[0].session_count, 1);
		assert!(!rows[0].already_open);

		let open = ["/home/alice/code/pong".to_string()];
		assert!(import_candidates(agents::CODEX, store, &open).unwrap()[0].already_open);
	}

	#[test]
	fn a_store_that_does_not_exist_has_nothing_to_import() {
		let gone = Path::new("/nonexistent/factorai-test-store");
		assert!(import_candidates(agents::CODEX, gone, &[]).unwrap().is_empty());
		assert!(import_candidates(agents::CLAUDE, gone, &[]).unwrap().is_empty());
	}
}
