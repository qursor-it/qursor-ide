//! F54. Local skill discovery never runs a skill or opens a renderer-supplied path.
use super::unified_chat::{chat_workspace, Provider};
use crate::{
	agents,
	db::Db,
	error::{AppError, AppResult},
	services::profiles,
	state::AppState,
};
use locus_core::services::hash::sha256_hex;
use serde::{Deserialize, Serialize};
use std::{
	collections::BTreeMap,
	fs,
	io::Read,
	path::{Path, PathBuf},
};
use tauri::State;

const MAX_BYTES: u64 = 64 * 1024;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SkillScope {
	project_id: String,
	folder_path: Option<String>,
	provider: Provider,
}

#[derive(Serialize)]
pub struct InstalledSkill {
	id: String,
	name: String,
	description: String,
	source: &'static str,
}

fn regular(path: &Path) -> Option<fs::Metadata> {
	let meta = path.symlink_metadata().ok()?;
	#[cfg(windows)]
	{
		use std::os::windows::fs::MetadataExt;
		use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
		if meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return None;
		}
	}
	(!meta.is_symlink()).then_some(meta)
}

fn read_skill(path: &Path) -> Option<String> {
	let meta = regular(path)?;
	if !meta.is_file() || meta.len() > MAX_BYTES {
		return None;
	}
	let mut text = String::new();
	fs::File::open(path).ok()?.take(MAX_BYTES + 1).read_to_string(&mut text).ok()?;
	(text.len() as u64 == meta.len() && !text.contains('\0') && !text.trim().is_empty())
		.then_some(text)
}

// shortcut: scalar and folded frontmatter only, use a YAML parser if structured fields become necessary.
fn fields(text: &str, fallback: &str) -> (String, String) {
	let mut name = fallback;
	let mut description = String::new();
	let mut lines = text.trim_start_matches('\u{feff}').lines().peekable();
	if lines.next() == Some("---") {
		while let Some(line) = lines.next() {
			if line == "---" {
				break;
			}
			if let Some(value) = line.strip_prefix("name:") {
				let value = value.trim().trim_matches(['"', '\'']);
				if !value.is_empty() && value.len() <= 128 && !value.contains(char::is_control) {
					name = value;
				}
			}
			if let Some(value) = line.strip_prefix("description:") {
				description = if value.trim().starts_with(['>', '|']) {
					std::iter::from_fn(|| lines.next_if(|line| line.starts_with([' ', '\t'])))
						.map(str::trim)
						.collect::<Vec<_>>()
						.join(" ")
				} else {
					value.trim().trim_matches(['"', '\'']).to_owned()
				};
			}
		}
	}
	(name.to_owned(), description.chars().take(512).collect())
}

fn roots(db: &Db, project: &str, provider: Provider, cwd: &Path) -> Vec<(&'static str, PathBuf)> {
	let mut roots = Vec::new();
	let mut add = |scope, base: &Path, relative: &str| {
		let mut path = base.to_owned();
		if !path.is_absolute() {
			return;
		}
		for part in relative.split('/') {
			path.push(part);
			if !regular(&path).is_some_and(|m| m.is_dir()) {
				return;
			}
		}
		roots.push((scope, path));
	};
	let config = match provider {
		Provider::Claude => {
			add("Project", cwd, ".claude/skills");
			Some(agents::CLAUDE)
		}
		Provider::Codex => {
			add("Project", cwd, ".codex/skills");
			Some(agents::CODEX)
		}
		Provider::Opencode => {
			add("Project", cwd, ".opencode/skills");
			None
		}
		Provider::Antigravity => {
			add("Project", cwd, ".agent/skills");
			None
		}
	};
	add("Project", cwd, ".agents/skills");
	if let Some(home) = config.and_then(|id| profiles::config_dir_for_spawn(db, id, project, None))
	{
		add("User", &home, "skills");
		if provider == Provider::Codex {
			add("User", &home, "skills/.system");
		}
	}
	if let Some(home) = dirs::home_dir() {
		match provider {
			Provider::Opencode => add("User", &home, ".config/opencode/skills"),
			Provider::Antigravity => add("User", &home, ".gemini/antigravity/skills"),
			_ => {}
		}
		add("User", &home, ".agents/skills");
	}
	roots
}

fn discover(
	roots: Vec<(&'static str, PathBuf)>,
	selected: Option<&str>,
) -> (Vec<InstalledSkill>, Option<String>) {
	let mut skills = BTreeMap::new();
	let mut body = None;
	for (source, root) in roots {
		let Ok(entries) = root.read_dir() else { continue };
		let mut paths: Vec<_> = entries.take(512).flatten().map(|e| e.path()).collect();
		paths.sort();
		for dir in paths {
			let Some(folder) = dir.file_name().and_then(|n| n.to_str()) else { continue };
			if folder.starts_with('.')
				|| folder.contains(char::is_control)
				|| !regular(&dir).is_some_and(|m| m.is_dir())
			{
				continue;
			}
			let path = dir.join("SKILL.md");
			let Some(text) = read_skill(&path) else { continue };
			let (name, description) = fields(&text, folder);
			skills.entry(name.to_lowercase()).or_insert_with(|| {
				let id = sha256_hex(format!("{}\0{text}", path.display()).as_bytes());
				if selected == Some(id.as_str()) {
					body = Some(text);
				}
				InstalledSkill { id, name, description, source }
			});
		}
	}
	(skills.into_values().collect(), body)
}

fn catalog(
	db: &Db,
	scope: SkillScope,
	selected: Option<&str>,
) -> AppResult<(Vec<InstalledSkill>, Option<String>)> {
	let cwd = chat_workspace(db, &scope.project_id, scope.folder_path.as_deref())?;
	Ok(discover(roots(db, &scope.project_id, scope.provider, Path::new(&cwd)), selected))
}

#[tauri::command]
pub async fn list_agent_skills(
	state: State<'_, AppState>,
	scope: SkillScope,
) -> AppResult<Vec<InstalledSkill>> {
	let db = state.db.clone();
	super::off_main(move || Ok(catalog(&db, scope, None)?.0)).await
}

#[tauri::command]
pub async fn read_agent_skill(
	state: State<'_, AppState>,
	scope: SkillScope,
	id: String,
) -> AppResult<String> {
	let db = state.db.clone();
	super::off_main(move || {
		catalog(&db, scope, Some(&id))?.1.ok_or_else(|| {
			AppError::NotFound("Skill changed or unavailable. Refresh skills.".into())
		})
	})
	.await
}

#[cfg(test)]
mod tests {
	use super::*;

	fn write(root: &Path, folder: &str, text: &str) {
		let dir = root.join(folder);
		fs::create_dir_all(&dir).expect("skill directory");
		fs::write(dir.join("SKILL.md"), text).expect("skill file");
	}

	#[test]
	fn project_wins_and_only_a_current_selection_returns_content() {
		let tmp = tempfile::tempdir().expect("skills");
		let project = tmp.path().join("project");
		let user = tmp.path().join("user");
		let text =
			"---\r\nname: 'Beta'\r\ndescription: >-\r\n  two\r\n  lines\r\n---\r\nprivate body";
		write(&project, "folder", text);
		write(&user, "beta", "duplicate");
		write(&user, "alpha", "plain instructions");
		write(&user, "binary", "bad\0data");
		write(&user, "large", &"x".repeat(MAX_BYTES as usize + 1));
		let roots = vec![("Project", project.clone()), ("User", user)];
		let (list, body) = discover(roots.clone(), None);
		assert!(body.is_none());
		assert_eq!(list.len(), 2);
		assert_eq!(list[0].name, "alpha");
		assert_eq!(list[1].name, "Beta");
		assert_eq!(list[1].description, "two lines");
		assert_eq!(list[1].source, "Project");
		assert!(!serde_json::to_string(&list).expect("metadata").contains("private body"));
		assert!(discover(roots.clone(), Some("../SKILL.md")).1.is_none());
		let id = &list[1].id;
		assert_eq!(discover(roots.clone(), Some(id)).1.as_deref(), Some(text));
		write(&project, "folder", "changed");
		assert!(discover(roots, Some(id)).1.is_none());
	}

	#[cfg(unix)]
	#[test]
	fn rejects_linked_directories_and_files() {
		use std::os::unix::fs::symlink;
		let tmp = tempfile::tempdir().expect("skills");
		let root = tmp.path().join("skills");
		write(tmp.path(), "outside", "private");
		fs::create_dir_all(root.join("file")).expect("directory");
		symlink(tmp.path().join("outside"), root.join("dir")).expect("linked directory");
		symlink(tmp.path().join("outside/SKILL.md"), root.join("file/SKILL.md"))
			.expect("linked file");
		assert!(discover(vec![("Project", root)], None).0.is_empty());
	}
}
