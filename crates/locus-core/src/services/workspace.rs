//! The workspace as rows: the projects you added and the sidebar's tree of them.
//! The pure reads behind the app's `commands::projects` and `commands::sidebar`,
//! here because resolving a server from a project file needs them in the core
//! (docs/superpowers/specs/2026-11-26-local-core-design.md §5a).

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection, OptionalExtension, Transaction};

use crate::agents;
use crate::db::Db;
use crate::error::{AppError, AppResult};
use crate::models::{Project, SidebarChild, SidebarRow};
use crate::services::{git, wsl};

/// Columns and aggregates for one workspace row, shared by every query that
/// returns a [`Project`] so the shape can't drift between them.
pub const PROJECT_SELECT: &str = "SELECT p.id, p.real_path, p.display_name, p.missing,
	-- Sub-agents don't count: the number answers how many sessions the project
	-- has, and an agent run on a session's behalf is part of that session
	-- rather than another one. Last activity is not filtered the same way --
	-- an agent working is the project being worked on.
	(SELECT COUNT(*) FROM sessions s
	   JOIN discovered_projects d ON d.id = s.discovered_id
	  WHERE d.project_id = p.id AND s.subagent_of IS NULL
	    AND s.id NOT IN (SELECT session_id FROM delegate_sessions)),
	(SELECT MAX(s.updated_at) FROM sessions s
	   JOIN discovered_projects d ON d.id = s.discovered_id
	  WHERE d.project_id = p.id
	    AND s.id NOT IN (SELECT session_id FROM delegate_sessions)),
	-- The assignment, and NULL meaning the default (F25 slice 3). A LEFT JOIN
	-- rather than a subquery pair, since both columns come from the one row.
	pr.id, pr.name
	FROM projects p
	LEFT JOIN project_profiles pp ON pp.project_id = p.id AND pp.agent = 'claude'
	LEFT JOIN profiles pr ON pr.id = pp.profile_id";

pub fn map_project(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
	let real_path: String = row.get(1)?;
	Ok(Project {
		id: row.get(0)?,
		// Computed here rather than stored, so it covers every project that was
		// ever added — including the ones added before this existed, and the
		// ones added on a machine that was not WSL (ADR-0044).
		windows_filesystem: wsl::is_windows_filesystem(Path::new(&real_path)),
		real_path,
		display_name: row.get(2)?,
		missing: row.get::<_, i64>(3)? != 0,
		session_count: row.get(4)?,
		last_session_at: row.get(5)?,
		profile_id: row.get(6)?,
		profile_name: row.get(7)?,
	})
}

/// Every project in the workspace, flat and by name.
///
/// **Flat on purpose, and not the sidebar's query.** The sidebar reads
/// `list_sidebar`, which returns the tree; this one answers "which projects are
/// in the workspace" for the four surfaces that want exactly that — the tab
/// strip, the project route, the import dialog and the search route. Since
/// ADR-0025 the order lives on `sidebar_rows`, so there is nothing here for a
/// caller to sort by except the name, and a stable alphabetical order beats
/// whatever SQLite would otherwise hand back.
pub fn list_projects_in(conn: &Connection) -> AppResult<Vec<Project>> {
	let sql = format!("{PROJECT_SELECT} ORDER BY p.display_name COLLATE NOCASE");
	let mut stmt = conn.prepare(&sql)?;
	let rows = stmt.query_map([], map_project)?.collect::<rusqlite::Result<Vec<_>>>()?;
	Ok(rows)
}

/// The folder a project points at, for the commands that need to touch disk.
pub fn project_path(conn: &Connection, id: &str) -> AppResult<PathBuf> {
	conn.query_row("SELECT real_path FROM projects WHERE id = ?1", params![id], |r| {
		r.get::<_, String>(0)
	})
	.map(PathBuf::from)
	.map_err(|_| AppError::NotFound(format!("project {id}")))
}

/// The tree, already ordered.
///
/// Two queries and an in-memory assembly rather than one recursive CTE: the rows
/// are counted in tens, the project payload is the same `PROJECT_SELECT` every
/// other command uses (so the shape cannot drift), and a CTE that had to carry
/// those aggregate subqueries through a join would be harder to read than this
/// is to write.
///
/// The `display_name` tie-break is doing real work — see this module's header on
/// sparse ordinals.
pub fn list_sidebar_in(conn: &Connection) -> AppResult<Vec<SidebarRow>> {
	let projects = list_projects_in(conn)?;
	let by_id: std::collections::HashMap<&str, &Project> =
		projects.iter().map(|p| (p.id.as_str(), p)).collect();

	let mut stmt = conn.prepare(
		"SELECT r.id, r.kind, r.parent_id, r.name, r.project_id
		   FROM sidebar_rows r
		   LEFT JOIN projects p ON p.id = r.project_id
		  ORDER BY r.sort_order, COALESCE(p.display_name, r.name) COLLATE NOCASE",
	)?;
	let rows: Vec<RawRow> = stmt
		.query_map([], |r| {
			Ok(RawRow {
				id: r.get(0)?,
				kind: r.get(1)?,
				parent_id: r.get(2)?,
				name: r.get(3)?,
				project_id: r.get(4)?,
			})
		})?
		.collect::<rusqlite::Result<_>>()?;
	drop(stmt);

	// Two passes so a child can be attached whatever order the flat result
	// arrived in — the ORDER BY above sorts within each scope, but a group's rows
	// and its children are interleaved in one result set.
	let mut out: Vec<SidebarRow> = Vec::new();
	let mut group_index: std::collections::HashMap<String, usize> =
		std::collections::HashMap::new();
	for row in rows.iter().filter(|r| r.parent_id.is_none()) {
		if row.kind == "group" {
			group_index.insert(row.id.clone(), out.len());
			out.push(SidebarRow::Group {
				row_id: row.id.clone(),
				// NOT NULL for a group row by CHECK; the fallback is for a
				// database somebody edited by hand.
				name: row.name.clone().unwrap_or_default(),
				children: Vec::new(),
			});
			continue;
		}
		// A row whose project is gone should be impossible — ON DELETE CASCADE
		// retires it — so skipping is a guard, not a branch the UI depends on.
		let Some(project) = row.project(&by_id) else { continue };
		out.push(SidebarRow::Project { row_id: row.id.clone(), project });
	}
	for row in &rows {
		let Some(parent) = row.parent_id.as_deref() else { continue };
		let Some(&index) = group_index.get(parent) else { continue };
		let Some(project) = row.project(&by_id) else { continue };
		if let Some(SidebarRow::Group { children, .. }) = out.get_mut(index) {
			children.push(SidebarChild { row_id: row.id.clone(), project });
		}
	}
	Ok(out)
}

/// One `sidebar_rows` row as the database hands it back, before it becomes a
/// [`SidebarRow`]. A named struct rather than a five-wide tuple, which clippy
/// objects to and which nobody could read at the call site anyway.
struct RawRow {
	id: String,
	kind: String,
	parent_id: Option<String>,
	name: Option<String>,
	project_id: Option<String>,
}

impl RawRow {
	fn project(&self, by_id: &std::collections::HashMap<&str, &Project>) -> Option<Project> {
		self.project_id.as_deref().and_then(|pid| by_id.get(pid)).map(|p| (*p).clone())
	}
}

/// Give a project a row at the top of the sidebar, or leave the one it has.
///
/// Called by `add_project`, which is idempotent by path — so this has to be too,
/// or re-adding a folder would give it a second row and `list_sidebar` would
/// draw it twice. The UNIQUE index on `project_id` would catch that; returning
/// early is what stops it becoming an error the user sees for doing something
/// reasonable.
pub fn ensure_project_row(tx: &Transaction<'_>, project_id: &str) -> AppResult<()> {
	let exists: bool = tx
		.query_row("SELECT 1 FROM sidebar_rows WHERE project_id = ?1", params![project_id], |_| {
			Ok(true)
		})
		.optional()?
		.unwrap_or(false);
	if exists {
		return Ok(());
	}
	tx.execute(
		"INSERT INTO sidebar_rows(id, kind, parent_id, sort_order, project_id, name)
		 VALUES(?1, 'project', NULL,
		        (SELECT COALESCE(MIN(sort_order), 0) - 1
		           FROM sidebar_rows WHERE parent_id IS NULL),
		        ?2, NULL)",
		params![uuid::Uuid::new_v4().to_string(), project_id],
	)?;
	Ok(())
}

/// The body of the app's `add_project` and the core's `project.add`, taking the database directly so the workspace
/// rules can be tested without a Tauri app.
pub fn add_project_in(db: &Db, path: &str) -> AppResult<Project> {
	let raw = PathBuf::from(path);
	if !raw.is_absolute() {
		return Err(AppError::InvalidInput(format!("not an absolute path: {path}")));
	}
	// Canonicalize so `/home/me/../me/code`, a trailing slash and a symlink all
	// land on one row.
	//
	// A folder that is *gone* can't be canonicalized, and whether that's an
	// error depends on why you're asking. From the picker it is: you can only
	// have browsed to a folder that exists, so a path that doesn't is a typo or
	// a race, and F1 says so under the section header. From the import list it
	// is not: the folder was deleted but every transcript survives, the row is
	// dimmed rather than hidden, and opening it to read that history is the
	// whole point.
	//
	// One rule covers both without a flag the caller can get wrong: a missing
	// folder is admissible **only if an agent already has history for it**.
	// That is exactly the set the import list can offer, and it excludes a
	// mistyped path, which no store has ever heard of.
	let (dir, missing, existing_real_path) = match raw.canonicalize() {
		Ok(d) => {
			if !d.is_dir() {
				return Err(AppError::InvalidInput(format!("not a directory: {path}")));
			}
			(d, false, None)
		}
		Err(_) => {
			// A gone leaf still has a useful identity when its parent exists:
			// canonicalizing that parent resolves dot segments, short names and
			// junctions without guessing how they map. If the parent is gone too,
			// retain the recorded spelling and use the exact history fallback.
			let missing_path = normalized_missing_path(&raw);
			let missing_path_text = missing_path.to_string_lossy().to_string();
			if !db.with(|conn| any_history_for(conn, &missing_path_text))? {
				return Err(AppError::NotFound(format!("no such directory: {path}")));
			}
			// Reuse the persisted spelling for a missing project. On Windows a
			// case- or prefix-variant of the same deleted folder is the same
			// project even though SQLite's UNIQUE(real_path) sees another string.
			let existing = db.with(|conn| project_path_for_identity(conn, &missing_path_text))?;
			let dir = existing.as_deref().map(PathBuf::from).unwrap_or(missing_path);
			(dir, true, existing)
		}
	};

	// Store ordinary drive/UNC paths so agent discovery and the renderer share
	// the same identity as the native picker (ADR-0074).
	#[cfg(windows)]
	let dir = dunce::simplified(&dir).to_path_buf();
	let real_path = existing_real_path.unwrap_or_else(|| dir.to_string_lossy().to_string());
	let display_name = agents::display_name_for_path(&real_path);
	let id = uuid::Uuid::new_v4().to_string();
	let now = chrono::Utc::now().timestamp_millis();

	// **The repository walks happen before the transaction opens** (PERF-08).
	// The project being added is not in the table yet, so its own checkouts are
	// claimed here — `add` leaves alone anything another project already owns, so
	// an idempotent re-add finds its existing entry rather than overwriting it.
	let mut owners = db.read(checkout_owners)?;
	owners.add(&id, &real_path);

	db.with_mut(|conn| {
		let tx = conn.transaction()?;
		tx.execute(
			"INSERT INTO projects(id, real_path, display_name, missing, opened_at)
			 VALUES(?1, ?2, ?3, ?4, ?5)
			 ON CONFLICT(real_path) DO UPDATE SET missing = excluded.missing",
			params![id, real_path, display_name, missing as i64, now],
		)?;
		// **A new project lands at the top of the sidebar**, which is where its
		// row comes from: since ADR-0025 a project has no position of its own,
		// only a row that has one. Idempotent, because `add_project` is — see
		// `ensure_project_row`.
		let row_project_id: String = tx.query_row(
			"SELECT id FROM projects WHERE real_path = ?1",
			params![real_path],
			|r| r.get(0),
		)?;
		ensure_project_row(&tx, &row_project_id)?;
		reconcile(&tx, &owners)?;
		tx.commit()?;
		Ok(())
	})?;

	db.with(|conn| project_by_path(conn, &real_path))
}

#[cfg(windows)]
fn normalized_missing_path(raw: &Path) -> PathBuf {
	let (Some(parent), Some(name)) = (raw.parent(), raw.file_name()) else {
		return raw.to_path_buf();
	};
	let Ok(parent) = parent.canonicalize() else {
		return raw.to_path_buf();
	};
	if !parent.is_dir() {
		return raw.to_path_buf();
	}
	let joined = parent.join(name);
	PathBuf::from(agents::path_identity::display_path(&joined.to_string_lossy()))
}

#[cfg(not(windows))]
fn normalized_missing_path(raw: &Path) -> PathBuf {
	raw.to_path_buf()
}

/// Link every discovered directory to the workspace folder it describes.
///
/// Exact path first,
/// exactly as it always was; the repository roll-up only ever touches what the
/// first pass left unlinked.
pub fn reconcile(conn: &Connection, owners: &CheckoutOwners) -> AppResult<()> {
	// Pass 1 — exact canonical path, and nothing else: an agent's own naming
	// scheme is its business. A session recorded in `/repo/apps/web` belongs to
	// `/repo/apps/web`, not to `/repo`, even when only the latter is open.
	// The OpenCode-specific ancestor fallback runs after both exact passes (ADR-0123).
	#[cfg(windows)]
	{
		let project_paths: HashMap<String, String> = {
			let mut stmt = conn.prepare("SELECT id, real_path FROM projects")?;
			let rows = stmt
				.query_map([], |row| Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?)))?
				.collect::<rusqlite::Result<Vec<_>>>()?;
			rows.into_iter().fold(HashMap::new(), |mut paths, (id, path)| {
				paths.entry(agents::path_identity::key(&path)).or_insert(id);
				paths
			})
		};
		let discovered: Vec<(i64, Option<String>)> = {
			let mut stmt = conn.prepare("SELECT id, real_path FROM discovered_projects")?;
			let rows = stmt
				.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
				.collect::<rusqlite::Result<_>>()?;
			rows
		};
		{
			let mut stmt =
				conn.prepare("UPDATE discovered_projects SET project_id = ?2 WHERE id = ?1")?;
			for (id, path) in discovered {
				let project_id = path
					.as_deref()
					.and_then(|path| project_paths.get(&agents::path_identity::key(path)));
				stmt.execute(params![id, project_id])?;
			}
		}
	}
	#[cfg(not(windows))]
	{
		conn.execute(
			"UPDATE discovered_projects
			    SET project_id = (SELECT p.id FROM projects p WHERE p.real_path = discovered_projects.real_path)
			  WHERE real_path IS NOT NULL",
			[],
		)?;
		// A directory whose folder we never identified can't belong to anything.
		conn.execute(
			"UPDATE discovered_projects SET project_id = NULL WHERE real_path IS NULL",
			[],
		)?;
	}
	link_worktrees(conn, owners)?;
	link_opencode_subdirectories(conn, owners)
}

fn link_opencode_subdirectories(conn: &Connection, owners: &CheckoutOwners) -> AppResult<()> {
	let mut unlinked = conn.prepare(
		"SELECT d.id, d.real_path FROM discovered_projects d JOIN profiles p ON p.id = d.profile_id
		 WHERE p.agent = ?1 AND d.project_id IS NULL AND d.real_path IS NOT NULL",
	)?;
	let unlinked = unlinked
		.query_map([agents::OPENCODE], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))?
		.collect::<rusqlite::Result<Vec<_>>>()?;
	if unlinked.is_empty() {
		return Ok(());
	}

	let mut projects = conn.prepare("SELECT real_path, id FROM projects")?;
	let roots = projects
		.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
		.map(|row| row.map(|(path, id)| (checkout_key(Path::new(&path)), id)))
		.collect::<rusqlite::Result<HashMap<_, _>>>()?;
	let mut update =
		conn.prepare("UPDATE discovered_projects SET project_id = ?2 WHERE id = ?1")?;
	for (id, directory) in unlinked {
		let directory = agents::path_identity::display_path(&directory);
		let path = Path::new(&directory);
		if !path.is_absolute() || path.components().any(|c| c == std::path::Component::ParentDir) {
			continue;
		}
		if let Some(owner) = path.ancestors().skip(1).find_map(|ancestor| {
			roots.get(&checkout_key(ancestor)).or_else(|| owners.get(ancestor))
		}) {
			update.execute(params![id, owner])?;
		}
	}
	Ok(())
}

/// Every checkout of every workspace project, mapped to the project that owns
/// it.
///
/// **Built before the caller opens its transaction** (PERF-08,
/// `specs/10-performance.md`). This is the libgit2 half of `reconcile`: one
/// repository discovery, one `.git/worktrees` listing and a `canonicalize` per
/// checkout, per project. It used to run *inside* the write transaction — on
/// every full scan, every scan of an unknown directory, and on the main thread
/// when a project was added — which put a C library's filesystem walk inside
/// the lock every reader was waiting on.
///
/// The map can be a moment stale by the time the transaction opens: a project
/// added in between is not in it. That is already the shape of this data —
/// `reconcile` runs on every scan and the next one corrects it — and the one
/// caller for which it would matter, `add_project_in`, adds its own project's
/// checkouts to the map before it starts.
///
/// First project wins if two of them somehow share a repository — which happens
/// when the main checkout *and* a worktree are both added, and in that case
/// pass 1 has already claimed the rows that matter, so the tie is between two
/// answers that are both defensible.
pub fn checkout_owners(conn: &Connection) -> AppResult<CheckoutOwners> {
	let mut stmt = conn.prepare("SELECT id, real_path FROM projects")?;
	let projects: Vec<(String, String)> =
		stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
	drop(stmt);

	let mut owners = CheckoutOwners::default();
	for (project_id, real_path) in &projects {
		owners.add(project_id, real_path);
	}
	Ok(owners)
}

/// The checkout → project map [`checkout_owners`] builds.
#[cfg(windows)]
type CheckoutKey = String;
#[cfg(not(windows))]
type CheckoutKey = PathBuf;

#[derive(Debug, Default)]
pub struct CheckoutOwners(HashMap<CheckoutKey, String>);

fn checkout_key(path: &Path) -> CheckoutKey {
	#[cfg(windows)]
	{
		agents::path_identity::key(&path.to_string_lossy())
	}
	#[cfg(not(windows))]
	{
		path.to_path_buf()
	}
}

impl CheckoutOwners {
	/// Walk one project's repository and claim its checkouts, leaving any that
	/// another project already claimed.
	pub fn add(&mut self, project_id: &str, real_path: &str) {
		for checkout in git::worktree_paths(real_path) {
			self.0.entry(checkout_key(&checkout)).or_insert_with(|| project_id.to_string());
		}
	}

	pub fn forget(&mut self, project_id: &str) {
		self.0.retain(|_, owner| owner != project_id);
	}

	fn get(&self, path: &Path) -> Option<&String> {
		self.0.get(&checkout_key(path))
	}

	fn is_empty(&self) -> bool {
		self.0.is_empty()
	}
}

/// Pass 2 — a directory that is a **checkout of a project's repository** belongs
/// to that project (F21, ADR-0019 § 1).
///
/// This is what makes a session the agent ran in `git worktree add`'s directory
/// appear under the project you actually added, instead of becoming a project
/// you never asked for. It is **not** the prefix scan ADR-0011 turned down: a
/// checkout is neither an ancestor nor a descendant of the project, so this is
/// membership in a set git enumerates, behind an exact-match rule that still
/// wins. Someone who added `~/wt/feature-x` as its own project keeps its
/// sessions there.
///
/// **Exact checkout match, not containment**, which keeps it symmetric with pass
/// 1: a session recorded in a *subdirectory* of a checkout does not roll up, for
/// the same reason one in a subdirectory of the project does not.
///
/// **No git reads happen here** (PERF-08). They did, inside the caller's
/// transaction; they are now [`checkout_owners`]'s, run before it opens. What
/// is left inside the transaction is a `canonicalize` per unlinked directory,
/// which is one `realpath` against a path the scan has just been reading.
fn link_worktrees(conn: &Connection, owner: &CheckoutOwners) -> AppResult<()> {
	let mut stmt = conn.prepare(
		"SELECT id, real_path FROM discovered_projects
		  WHERE project_id IS NULL AND real_path IS NOT NULL",
	)?;
	let unlinked: Vec<(i64, String)> =
		stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
	drop(stmt);
	if unlinked.is_empty() {
		return Ok(());
	}

	if owner.is_empty() {
		return Ok(());
	}

	let mut stmt = conn.prepare("UPDATE discovered_projects SET project_id = ?2 WHERE id = ?1")?;
	for (id, real_path) in unlinked {
		let canonical =
			std::fs::canonicalize(&real_path).unwrap_or_else(|_| PathBuf::from(&real_path));
		if let Some(project_id) = owner.get(&canonical) {
			stmt.execute(params![id, project_id])?;
		}
	}
	Ok(())
}

/// Does any agent's store hold transcripts for this exact folder? The test that
/// separates "the folder was deleted" from "that path never existed".
fn any_history_for(conn: &Connection, real_path: &str) -> AppResult<bool> {
	#[cfg(windows)]
	{
		let mut stmt =
			conn.prepare("SELECT real_path FROM discovered_projects WHERE real_path IS NOT NULL")?;
		let paths = stmt
			.query_map([], |row| row.get::<_, String>(0))?
			.collect::<rusqlite::Result<Vec<_>>>()?;
		Ok(paths.iter().any(|path| agents::path_identity::same(path, real_path)))
	}
	#[cfg(not(windows))]
	{
		Ok(conn
			.query_row(
				"SELECT 1 FROM discovered_projects WHERE real_path = ?1",
				params![real_path],
				|_| Ok(true),
			)
			.optional()?
			.unwrap_or(false))
	}
}

fn project_path_for_identity(conn: &Connection, real_path: &str) -> AppResult<Option<String>> {
	let mut stmt = conn.prepare("SELECT real_path FROM projects")?;
	let paths =
		stmt.query_map([], |row| row.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
	Ok(paths.into_iter().find(|path| agents::path_identity::same(path, real_path)))
}

fn project_by_path(conn: &Connection, real_path: &str) -> AppResult<Project> {
	let sql = format!("{PROJECT_SELECT} WHERE p.real_path = ?1");
	conn.query_row(&sql, params![real_path], map_project)
		.map_err(|_| AppError::NotFound(format!("project at {real_path}")))
}
