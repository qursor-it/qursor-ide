//! F54.3. Snapshot working bytes, including unstaged edits and local line endings.
//! git2 only reads the index. Nothing enters Git's object store or chat history.
use anyhow::{ensure, Context, Result};
use git2::{Index, Patch, Repository, RepositoryState};
use locus_core::services::{hash::sha256_hex, redact::redact};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashSet, VecDeque};
use std::fs::{self, Permissions};
use std::io::{ErrorKind, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::SystemTime;
use tempfile::NamedTempFile;
use zeroize::Zeroizing;

#[cfg(windows)]
use dunce::canonicalize;
#[cfg(not(windows))]
use std::fs::canonicalize;

const FILE_BYTES: usize = 256 * 1024;
const SNAPSHOT_BYTES: usize = 32 * 1024 * 1024;
const CHANGE_BYTES: usize = 4 * 1024 * 1024;
const MAX_ENTRIES: usize = 8192;
const MAX_CHANGES: usize = 128;
const MAX_HISTORY: usize = 16;
const HISTORY_BYTES: usize = 32 * 1024 * 1024;

#[derive(PartialEq)]
struct Revision {
	git_dir: PathBuf,
	branch: Vec<u8>,
	head: git2::Oid,
	index: String,
}

fn revision(root: &Path) -> Result<(Revision, Index, PathBuf)> {
	ensure!(canonicalize(root)? == root, "Workspace moved.");
	let repo = Repository::discover(root)?;
	let workdir = canonicalize(repo.workdir().context("No working directory.")?)?;
	let prefix = root.strip_prefix(workdir)?.to_owned();
	let head = repo.head()?;
	let index = repo.index()?;
	ensure!(
		repo.state() == RepositoryState::Clean && !index.has_conflicts(),
		"Git operation in progress."
	);
	ensure!(index.len() <= MAX_ENTRIES, "Too many tracked files.");
	// Ignore stat cache refreshes by git status. Include staged paths, modes, flags and IDs.
	let mut staged = Vec::new();
	for entry in index.iter() {
		ensure!(entry.path.len() <= 4096, "Tracked path too long.");
		staged.extend_from_slice(&entry.path);
		staged.push(0);
		staged.extend_from_slice(entry.id.as_bytes());
		staged.extend_from_slice(&entry.mode.to_le_bytes());
		staged.extend_from_slice(&entry.flags.to_le_bytes());
		staged.extend_from_slice(&entry.flags_extended.to_le_bytes());
	}
	let revision = Revision {
		git_dir: canonicalize(repo.path())?,
		branch: head.name_bytes().to_vec(),
		head: head.target().context("Missing HEAD.")?,
		index: sha256_hex(&staged),
	};
	Ok((revision, index, prefix))
}

#[derive(PartialEq)]
struct FileState {
	text: Zeroizing<String>,
	permissions: Permissions,
	modified: SystemTime,
}

fn eligible(path: &str) -> bool {
	!path.contains(['\\', ':'])
		&& !path.chars().any(char::is_control)
		&& path.split('/').all(|part| {
			let name = part.to_ascii_lowercase();
			!matches!(
				name.as_str(),
				"" | "."
					| ".."
					| ".git"
					| ".ssh"
					| ".npmrc"
					| ".netrc"
					| "credentials"
					| "credentials.json"
					| "id_rsa"
					| "id_ed25519"
			) && !name.ends_with([' ', '.'])
				&& !name.starts_with(".env")
				&& !name.ends_with(".pem")
				&& !name.ends_with(".key")
		})
}

fn linked(meta: &fs::Metadata) -> bool {
	#[cfg(windows)]
	{
		use std::os::windows::fs::MetadataExt;
		use windows_sys::Win32::Storage::FileSystem::FILE_ATTRIBUTE_REPARSE_POINT;
		meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0
	}
	#[cfg(not(windows))]
	meta.is_symlink()
}

/// Only a missing leaf counts as a deletion. A missing, linked or redirected
/// parent must never become an invitation to create files elsewhere.
fn read(root: &Path, path: &str) -> Result<Option<FileState>> {
	let mut full = root.to_path_buf();
	let mut parts = path.split('/').peekable();
	while let Some(part) = parts.next() {
		full.push(part);
		if parts.peek().is_some() {
			let meta = fs::symlink_metadata(&full)?;
			ensure!(meta.is_dir() && !linked(&meta), "Unsafe directory.");
		}
	}
	let meta = match fs::symlink_metadata(&full) {
		Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
		result => result?,
	};
	ensure!(
		meta.is_file() && !linked(&meta) && meta.len() <= FILE_BYTES as u64,
		"Unsupported file."
	);
	let mut text = Zeroizing::new(String::with_capacity(meta.len() as usize));
	fs::File::open(full)?.take(FILE_BYTES as u64 + 1).read_to_string(&mut text)?;
	ensure!(text.len() == meta.len() as usize && !text.contains('\0'), "Unsupported text.");
	Ok(Some(FileState { text, permissions: meta.permissions(), modified: meta.modified()? }))
}

pub(super) struct Snapshot {
	root: PathBuf,
	revision: Revision,
	files: BTreeMap<String, FileState>,
}

pub(super) fn capture(cwd: &str) -> Result<Snapshot> {
	let root = canonicalize(cwd)?;
	let (revision, index, prefix) = revision(&root)?;
	let mut files = BTreeMap::new();
	let mut size = 0;
	for entry in index.iter() {
		if !matches!(entry.mode, 0o100644 | 0o100755) {
			continue;
		}
		let Ok(name) = std::str::from_utf8(&entry.path) else { continue };
		if !eligible(name) {
			continue;
		}
		let Ok(path) = Path::new(name).strip_prefix(&prefix) else { continue };
		let Some(path) = path.to_str().filter(|s| !s.is_empty()) else { continue };
		if let Ok(Some(state)) = read(&root, path) {
			size += path.len() + state.text.len();
			ensure!(size <= SNAPSHOT_BYTES, "Workspace exceeds the checkpoint size limit.");
			files.insert(path.to_owned(), state);
		}
	}
	Ok(Snapshot { root, revision, files })
}

struct Change {
	before: FileState,
	after: Option<FileState>,
	diff: Option<String>,
}

struct Checkpoint {
	root: PathBuf,
	revision: Option<Revision>,
	files: BTreeMap<String, Change>,
	restored: Mutex<HashSet<String>>,
	bytes: usize,
}

static HISTORY: Mutex<VecDeque<(String, Arc<Checkpoint>)>> = Mutex::new(VecDeque::new());

// Bound both the payload and the number of rendered lines. Never offer an
// undo where the user could only inspect part of the diff.
fn diff(
	path: &str,
	before: &FileState,
	after: Option<&FileState>,
	budget: &mut (usize, usize),
) -> Result<String> {
	let name = Some(Path::new(path));
	let mut patch = Patch::from_buffers(
		before.text.as_bytes(),
		name,
		after.map_or(&[][..], |v| v.text.as_bytes()),
		name,
		None,
	)?;
	let buf = patch.to_buf()?;
	let mut text = std::str::from_utf8(&buf)?.to_owned();
	if after.is_none() {
		text.insert_str(0, "File deleted\n");
	}
	ensure!(!text.is_empty() && text.len() <= budget.0, "Diff too large.");
	let text = redact(&text);
	let lines = text.lines().count();
	ensure!(text.len() <= budget.0 && lines <= budget.1, "Diff too large.");
	budget.0 -= text.len();
	budget.1 -= lines;
	Ok(text)
}

pub(super) fn finish(before: Snapshot) -> Result<Option<String>> {
	let Snapshot { root, revision: initial, files } = before;
	let (current, _, _) = revision(&root)?;
	ensure!(initial.git_dir == current.git_dir, "Workspace changed.");
	let mut checkpoint = Checkpoint {
		root,
		revision: (initial == current).then_some(initial),
		files: BTreeMap::new(),
		restored: Mutex::default(),
		bytes: 0,
	};
	let mut budget = (512 * 1024, 8000);
	for (path, before) in files {
		let Ok(after) = read(&checkpoint.root, &path) else { continue };
		if after
			.as_ref()
			.is_some_and(|v| v.text == before.text || v.permissions != before.permissions)
		{
			continue;
		}
		checkpoint.bytes +=
			path.len() + before.text.len() + after.as_ref().map_or(0, |v| v.text.len());
		ensure!(
			checkpoint.files.len() < MAX_CHANGES && checkpoint.bytes <= CHANGE_BYTES,
			"Too many changes."
		);
		let diff = diff(&path, &before, after.as_ref(), &mut budget).ok();
		checkpoint.files.insert(path, Change { before, after, diff });
	}
	if checkpoint.files.is_empty() {
		return Ok(None);
	}
	checkpoint.bytes += 512 * 1024 - budget.0;
	let id = uuid::Uuid::new_v4().to_string();
	let mut history = HISTORY.lock();
	history.push_back((id.clone(), Arc::new(checkpoint)));
	while history.len() > MAX_HISTORY
		|| history.iter().map(|(_, c)| c.bytes).sum::<usize>() > HISTORY_BYTES
	{
		history.pop_front();
	}
	Ok(Some(id))
}

fn lookup(id: &str) -> Result<Arc<Checkpoint>> {
	HISTORY
		.lock()
		.iter()
		.find(|(key, _)| key == id)
		.map(|(_, cp)| cp.clone())
		.context("This checkpoint has expired.")
}

pub(super) fn cwd(id: &str) -> Result<String> {
	Ok(lookup(id)?.root.to_string_lossy().into_owned())
}

impl Checkpoint {
	fn unchanged(&self) -> bool {
		self.revision.as_ref().is_some_and(|expected| {
			revision(&self.root).is_ok_and(|(current, _, _)| &current == expected)
		})
	}
	fn verify(&self, path: &str, restored: &HashSet<String>) -> Result<&Change> {
		let change = self.files.get(path).context("Unknown checkpoint file.")?;
		ensure!(change.diff.is_some() && !restored.contains(path), "This file is review only.");
		ensure!(
			read(&self.root, path).is_ok_and(|state| state == change.after),
			"{path} changed since the checkpoint."
		);
		Ok(change)
	}
}

pub(super) fn review(id: &str) -> Result<Value> {
	let cp = lookup(id)?;
	let restored = cp.restored.lock();
	let unchanged = cp.unchanged();
	let files: Vec<_> = cp.files.iter().map(|(path, change)| json!({
		"path":path, "diff":change.diff.as_deref().unwrap_or("Diff unavailable or too large to display."),
		"restorable":unchanged && cp.verify(path,&restored).is_ok(),
	})).collect();
	Ok(json!({"cwd":cp.root, "files":files}))
}

pub(super) fn restore(id: &str, paths: &[String]) -> Result<()> {
	let cp = lookup(id)?;
	let mut restored = cp.restored.lock();
	ensure!(!paths.is_empty() && paths.len() <= cp.files.len(), "Select checkpoint files.");
	ensure!(cp.unchanged(), "Git HEAD or index changed. This checkpoint is review only.");
	let mut selected = HashSet::new();
	let mut prepared = Vec::new();
	// Prepare every replacement before changing any target. As with F26,
	// each replacement is atomic. A filesystem failure can interrupt a batch.
	for path in paths {
		ensure!(selected.insert(path), "Duplicate checkpoint path.");
		let change = cp.verify(path, &restored)?;
		let target = cp.root.join(path);
		let mut temp = NamedTempFile::new_in(target.parent().context("Invalid file path.")?)?;
		temp.write_all(change.before.text.as_bytes())?;
		temp.as_file().set_permissions(change.before.permissions.clone())?;
		temp.as_file().sync_all()?;
		prepared.push((path, target, temp));
	}
	ensure!(cp.unchanged(), "Git HEAD or index changed during restore.");
	for (path, target, temp) in prepared {
		let change = cp.verify(path, &restored)?;
		if change.after.is_none() {
			temp.persist_noclobber(target)?;
		} else {
			temp.persist(target)?;
		}
		restored.insert(path.clone());
	}
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;
	use git2::Signature;
	use tempfile::TempDir;

	fn workspace() -> Result<(TempDir, Repository)> {
		let dir = tempfile::tempdir()?;
		let repo = Repository::init(dir.path())?;
		fs::create_dir(dir.path().join("src"))?;
		let mut index = repo.index()?;
		for name in ["src/a.txt", "src/b.txt", "other.txt", ".env.local"] {
			fs::write(dir.path().join(name), "original\n")?;
			index.add_path(Path::new(name))?;
		}
		index.write()?;
		let author = Signature::now("Test", "test@example.invalid")?;
		repo.commit(
			Some("HEAD"),
			&author,
			&author,
			"initial",
			&repo.find_tree(index.write_tree()?)?,
			&[],
		)?;
		Ok((dir, repo))
	}

	fn snapshot(dir: &TempDir) -> Result<Snapshot> {
		capture(&dir.path().to_string_lossy())
	}

	#[test]
	fn restores_selected_working_bytes_without_touching_staged_or_unrelated_work() -> Result<()> {
		let (dir, repo) = workspace()?;
		let a = dir.path().join("src/a.txt");
		let b = dir.path().join("src/b.txt");
		fs::write(&a, "staged\n")?;
		let mut index = repo.index()?;
		index.add_path(Path::new("src/a.txt"))?;
		index.write()?;
		let staged = fs::read(repo.path().join("index"))?;
		fs::write(&a, "local edit\r\n")?;
		let before = snapshot(&dir)?;
		fs::write(&a, "changed\n")?;
		fs::write(&b, "also changed\n")?;
		let id = finish(before)?.context("missing checkpoint")?;
		assert_eq!(Path::new(&cwd(&id)?), canonicalize(dir.path())?);
		let info = review(&id)?;
		assert_eq!(info["files"][0]["path"], "src/a.txt");
		assert_eq!(info["files"][0]["restorable"], true);
		assert!(info["files"][0]["diff"]
			.as_str()
			.is_some_and(|s| s.contains("-local edit") && s.contains("+changed")));
		restore(&id, &["src/a.txt".into()])?;
		assert_eq!(fs::read(a)?, b"local edit\r\n");
		assert_eq!(fs::read(b)?, b"also changed\n");
		assert_eq!(fs::read(repo.path().join("index"))?, staged);
		assert_eq!(review(&id)?["files"][0]["restorable"], false);
		assert_eq!(review(&id)?["files"][1]["restorable"], true);
		Ok(())
	}

	#[test]
	fn rejects_stale_batch_and_forged_paths_before_any_target_changes() -> Result<()> {
		let (dir, _) = workspace()?;
		let before = snapshot(&dir)?;
		let a = dir.path().join("src/a.txt");
		let b = dir.path().join("src/b.txt");
		fs::write(&a, "one")?;
		fs::remove_file(&b)?;
		let id = finish(before)?.context("missing checkpoint")?;
		fs::write(&b, "new work")?;
		for path in ["src/b.txt", "src/a.txt", "other.txt", "../other.txt"] {
			assert!(restore(&id, &["src/a.txt".into(), path.into()]).is_err());
		}
		assert!(restore(&id, &[]).is_err());
		assert!(review("unknown").is_err());
		assert_eq!(fs::read(a)?, b"one");
		assert_eq!(fs::read(b)?, b"new work");
		Ok(())
	}

	#[test]
	fn only_restores_a_deletion_once_and_respects_the_project_subdirectory() -> Result<()> {
		let (dir, _) = workspace()?;
		let src = dir.path().join("src");
		let a = src.join("a.txt");
		let before = capture(&src.to_string_lossy())?;
		fs::remove_file(&a)?;
		fs::write(dir.path().join("other.txt"), "outside project")?;
		let id = finish(before)?.context("missing checkpoint")?;
		assert_eq!(review(&id)?["files"].as_array().map(Vec::len), Some(1));
		restore(&id, &["a.txt".into()])?;
		assert_eq!(fs::read(&a)?, b"original\n");
		fs::remove_file(a)?;
		assert!(restore(&id, &["a.txt".into()]).is_err());
		Ok(())
	}

	#[test]
	fn changed_index_or_branch_disables_restore_even_at_same_commit() -> Result<()> {
		let (dir, repo) = workspace()?;
		let before = snapshot(&dir)?;
		fs::write(dir.path().join("src/a.txt"), "changed")?;
		let id = finish(before)?.context("missing checkpoint")?;
		let head = repo.head()?;
		repo.branch("other", &head.peel_to_commit()?, false)?;
		repo.set_head("refs/heads/other")?;
		assert!(restore(&id, &["src/a.txt".into()]).is_err());
		repo.set_head(head.name()?)?;
		assert_eq!(review(&id)?["files"][0]["restorable"], true);
		let mut index = repo.index()?;
		index.add_path(Path::new("src/a.txt"))?;
		index.write()?;
		assert!(restore(&id, &["src/a.txt".into()]).is_err());
		assert_eq!(review(&id)?["files"][0]["restorable"], false);
		Ok(())
	}

	#[test]
	fn skips_untracked_credentials_binary_and_oversized_files() -> Result<()> {
		let (dir, _) = workspace()?;
		let before = snapshot(&dir)?;
		fs::write(dir.path().join(".env.local"), "secret")?;
		fs::write(dir.path().join("untracked.txt"), "local")?;
		fs::write(dir.path().join("src/a.txt"), [0, 1, 2])?;
		fs::write(dir.path().join("src/b.txt"), vec![b'x'; FILE_BYTES + 1])?;
		assert!(finish(before)?.is_none());
		for bad in ["/outside", "../a", "a/../b", "c:/file", "a\\b", ".git/config", "a:ads"] {
			assert!(!eligible(bad));
		}
		Ok(())
	}

	#[cfg(unix)]
	#[test]
	fn refuses_a_redirected_parent_even_if_the_target_is_identical() -> Result<()> {
		let (dir, _) = workspace()?;
		let src = dir.path().join("src");
		let before = snapshot(&dir)?;
		fs::write(src.join("a.txt"), "edit")?;
		let id = finish(before)?.context("missing checkpoint")?;
		let other = tempfile::tempdir()?;
		let moved = other.path().join("src");
		fs::rename(&src, &moved)?;
		std::os::unix::fs::symlink(&moved, &src)?;
		assert!(restore(&id, &["src/a.txt".into()]).is_err());
		assert_eq!(fs::read(moved.join("a.txt"))?, b"edit");
		Ok(())
	}
}
