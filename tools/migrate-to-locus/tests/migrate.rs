use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::Duration;

use anyhow::{anyhow, Result};
use migrate_to_locus::{run, Config, KeyStore, OsKeychain, Outcome, Processes};
use rusqlite::Connection;
use tempfile::TempDir;

const FROM: &str = "it.qursor.ide";
const TO: &str = "it.qursor.locus";

#[derive(Default)]
struct Keys {
	map: Mutex<HashMap<String, Vec<u8>>>,
	fail_set: bool,
	/// Reads of the new entry come back changed, as a keychain that lost the write would.
	corrupt_readback: bool,
}

impl Keys {
	fn with_old(key: &[u8]) -> Keys {
		let k = Keys::default();
		k.map.lock().unwrap().insert(FROM.into(), key.to_vec());
		k
	}
	fn has(&self, service: &str) -> bool {
		self.map.lock().unwrap().contains_key(service)
	}
}

impl KeyStore for Keys {
	fn get(&self, service: &str) -> Result<Option<Vec<u8>>> {
		let v = self.map.lock().unwrap().get(service).cloned();
		Ok(match v {
			Some(mut v)
				if self.corrupt_readback
					&& service == TO
					&& self.map.lock().unwrap().get(FROM) == Some(&v) =>
			{
				v.push(0);
				Some(v)
			}
			v => v,
		})
	}
	fn set(&self, service: &str, key: &[u8]) -> Result<()> {
		if self.fail_set {
			return Err(anyhow!("injected"));
		}
		self.map.lock().unwrap().insert(service.into(), key.to_vec());
		Ok(())
	}
	fn delete(&self, service: &str) -> Result<()> {
		self.map.lock().unwrap().remove(service);
		Ok(())
	}
}

struct Alive {
	names: Vec<String>,
	locked: bool,
}
impl Alive {
	fn none() -> Alive {
		Alive { names: vec![], locked: false }
	}
}
impl Processes for Alive {
	fn running(&self) -> Result<Vec<String>> {
		Ok(self.names.clone())
	}
	fn profile_locked(&self, _lockfile: &Path) -> bool {
		self.locked
	}
}

struct Env {
	_dir: TempDir,
	appdata: PathBuf,
	local: PathBuf,
}

impl Env {
	fn new() -> Env {
		let dir = tempfile::tempdir().unwrap();
		let appdata = dir.path().join("Roaming");
		let local = dir.path().join("Local");
		fs::create_dir_all(&appdata).unwrap();
		fs::create_dir_all(&local).unwrap();
		Env { _dir: dir, appdata, local }
	}
	fn src(&self) -> PathBuf {
		self.appdata.join(FROM)
	}
	fn dst(&self) -> PathBuf {
		self.appdata.join(TO)
	}
	fn cfg(&self, dry_run: bool) -> Config {
		Config {
			appdata: self.appdata.clone(),
			localappdata: self.local.clone(),
			from_id: FROM.into(),
			to_id: TO.into(),
			install_dir: None,
			dry_run,
			wait: Duration::ZERO,
			log: self.local.join(TO).join("migrate-to-locus.log"),
		}
	}
	fn run(&self, keys: &Keys) -> Result<Outcome> {
		run(&self.cfg(false), keys, &Alive::none())
	}
	/// A source folder: a database, a vault file, the core's runtime files and a
	/// WebView2 profile with one cache and one login.
	fn seed(&self) -> Connection {
		let data = self.src();
		fs::create_dir_all(data.join("core")).unwrap();
		fs::create_dir_all(data.join("servers").join("srv1")).unwrap();
		fs::write(data.join("vault.json"), "vault").unwrap();
		fs::write(data.join("core/core.json"), "secret").unwrap();
		fs::write(data.join("core/core.lock"), "lock").unwrap();
		fs::write(data.join("core/core.log"), "log").unwrap();
		let web = self.local.join(FROM).join("EBWebView");
		for (dir, file) in [
			("Default/Cache", "c"),
			("Default/Code Cache", "c"),
			("Default/GPUCache", "c"),
			("GrShaderCache", "c"),
			("ShaderCache", "c"),
			("Crashpad", "c"),
			("Default/Local Storage", "login"),
		] {
			fs::create_dir_all(web.join(dir)).unwrap();
			fs::write(web.join(dir).join(file), file).unwrap();
		}
		let conn = Connection::open(data.join("factorai.db")).unwrap();
		conn.execute_batch("PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;").unwrap();
		// The app's own schema: every migration file in order. The ledger rows are
		// written by the core's Rust, so they are added here the same way.
		let dir =
			Path::new(env!("CARGO_MANIFEST_DIR")).join("../../crates/locus-core/src/db/migrations");
		let mut files: Vec<_> = fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()).collect();
		files.sort();
		for f in files {
			conn.execute_batch(&fs::read_to_string(&f).unwrap()).unwrap();
			let name = f.file_stem().unwrap().to_string_lossy().into_owned();
			conn.execute(
				"INSERT OR IGNORE INTO _meta(key, value) VALUES (?1, '1')",
				[format!("migration:{name}")],
			)
			.unwrap();
		}
		conn.execute_batch(
			"INSERT INTO discovered_projects(profile_id, key) SELECT id, 'k' FROM profiles LIMIT 1;",
		)
		.unwrap();
		conn
	}
	/// Every file under `dir` with its bytes, for before/after comparison.
	fn snapshot(dir: &Path) -> Vec<(PathBuf, Vec<u8>)> {
		fn walk(dir: &Path, out: &mut Vec<(PathBuf, Vec<u8>)>) {
			for e in fs::read_dir(dir).unwrap() {
				let p = e.unwrap().path();
				if p.is_dir() {
					walk(&p, out);
				} else {
					out.push((p.clone(), fs::read(&p).unwrap()));
				}
			}
		}
		let mut out = Vec::new();
		walk(dir, &mut out);
		out.sort();
		out
	}
	fn leftovers(&self) -> Vec<String> {
		[&self.appdata, &self.local]
			.iter()
			.flat_map(|d| fs::read_dir(d).unwrap())
			.map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
			.filter(|n| n.contains(".migrating") || n.contains(".bak-"))
			.collect()
	}
}

fn project(path: &str) -> String {
	format!("INSERT INTO projects(id, real_path, display_name, opened_at) VALUES ('{path}', '{path}', 'n', 0);")
}

fn session(id: &str, cwd: &str, last_cwd: &str) -> String {
	format!(
		"INSERT INTO sessions(id, discovered_id, created_at, updated_at, file_mtime, file_size, cwd, last_cwd)
		 VALUES ('{id}', (SELECT id FROM discovered_projects LIMIT 1), 0, 0, 0, 0, '{cwd}', '{last_cwd}');"
	)
}

fn count(db: &Path, sql: &str) -> i64 {
	Connection::open(db).unwrap().query_row(sql, [], |r| r.get(0)).unwrap()
}

#[test]
fn migrates_everything_including_rows_only_in_the_wal() {
	let env = Env::new();
	let writer = env.seed(); // stays open: its rows live only in factorai.db-wal
	let servers = env.src().join("servers").join("srv1");
	let user_path = r"C:\work\it.qursor.ide\servers\mine";
	writer
		.execute_batch(&format!(
			"{} {} {} {} INSERT INTO messages(session_id, role, body) VALUES ('s1', 'user', 'hello it.qursor.ide');",
			project(&servers.to_string_lossy()),
			project(user_path),
			project(&env.src().join("servers").to_string_lossy()),
			session("s1", &servers.to_string_lossy(), user_path),
		))
		.unwrap();
	assert!(env.src().join("factorai.db-wal").metadata().unwrap().len() > 0);
	let keys = Keys::with_old(b"vault-key");

	assert_eq!(env.run(&keys).unwrap(), Outcome::Migrated);

	let db = env.dst().join("locus.db");
	assert_eq!(count(&db, "SELECT COUNT(*) FROM projects"), 3);
	assert_eq!(count(&db, "SELECT COUNT(*) FROM messages WHERE body = 'hello it.qursor.ide'"), 1);
	let new_servers = env.dst().join("servers");
	let conn = Connection::open(&db).unwrap();
	let paths: Vec<String> = conn
		.prepare("SELECT real_path FROM projects ORDER BY rowid")
		.unwrap()
		.query_map([], |r| r.get(0))
		.unwrap()
		.map(|r| r.unwrap())
		.collect();
	assert_eq!(paths[0], new_servers.join("srv1").to_string_lossy());
	assert_eq!(paths[1], user_path);
	assert_eq!(paths[2], new_servers.to_string_lossy());
	let (cwd, last): (String, String) = conn
		.query_row("SELECT cwd, last_cwd FROM sessions", [], |r| Ok((r.get(0)?, r.get(1)?)))
		.unwrap();
	assert_eq!(cwd, new_servers.join("srv1").to_string_lossy());
	assert_eq!(last, user_path);

	assert!(!env.dst().join("factorai.db").exists());
	assert!(!env.dst().join("core/core.json").exists());
	assert!(!env.dst().join("core/core.lock").exists());
	assert_eq!(fs::read_to_string(env.dst().join("vault.json")).unwrap(), "vault");
	assert!(env.dst().join("core/core.log").exists());
	assert!(env.dst().join("migrated-from-qursor.json").exists());
	assert!(env.src().join("MIGRATED-TO-LOCUS.json").exists());
	// The source database still holds the old paths: only the copy is rewritten.
	drop(writer);
	assert_eq!(
		count(
			&env.src().join("factorai.db"),
			"SELECT COUNT(*) FROM projects WHERE real_path LIKE '%srv1'"
		),
		1
	);

	let web = env.local.join(TO).join("EBWebView");
	assert!(web.join("Default/Local Storage/login").exists());
	for cache in [
		"Default/Cache",
		"Default/Code Cache",
		"Default/GPUCache",
		"GrShaderCache",
		"ShaderCache",
		"Crashpad",
	] {
		assert!(!web.join(cache).exists(), "{cache} was copied");
	}
	assert_eq!(keys.get(TO).unwrap().unwrap(), b"vault-key");
	assert!(keys.has(FROM));
	assert!(env.leftovers().is_empty());
	assert!(fs::read_to_string(env.local.join(TO).join("migrate-to-locus.log"))
		.unwrap()
		.contains("migrated"));

	assert_eq!(env.run(&keys).unwrap(), Outcome::AlreadyDone);
}

#[test]
fn nothing_to_migrate() {
	let env = Env::new();
	assert_eq!(env.run(&Keys::default()).unwrap(), Outcome::NothingToMigrate);
	assert!(!env.dst().exists());
}

#[test]
fn a_target_with_data_is_left_byte_identical() {
	let env = Env::new();
	drop(env.seed());
	fs::create_dir_all(env.dst()).unwrap();
	let target = Connection::open(env.dst().join("locus.db")).unwrap();
	target
		.execute_batch("CREATE TABLE projects (id INTEGER, real_path TEXT); INSERT INTO projects VALUES (1, 'x');")
		.unwrap();
	drop(target);
	let before = Env::snapshot(&env.dst());
	let keys = Keys::with_old(b"k");

	assert_eq!(env.run(&keys).unwrap(), Outcome::TargetHasData);

	assert_eq!(Env::snapshot(&env.dst()), before);
	assert!(!keys.has(TO));
	assert!(!env.src().join("MIGRATED-TO-LOCUS.json").exists());
}

#[test]
fn an_empty_target_is_set_aside_and_restored_on_failure() {
	let env = Env::new();
	drop(env.seed());
	fs::create_dir_all(env.dst()).unwrap();
	let target = Connection::open(env.dst().join("locus.db")).unwrap();
	target
		.execute_batch("CREATE TABLE projects (id INTEGER); CREATE TABLE sessions (id INTEGER);")
		.unwrap();
	drop(target);
	fs::write(env.dst().join("note"), "mine").unwrap();
	let before = Env::snapshot(&env.dst());

	let failing = Keys { fail_set: true, ..Keys::with_old(b"k") };
	assert!(env.run(&failing).is_err());
	assert_eq!(Env::snapshot(&env.dst()), before);
	assert!(env.leftovers().is_empty());

	assert_eq!(env.run(&Keys::with_old(b"k")).unwrap(), Outcome::Migrated);
	assert!(env.dst().join("migrated-from-qursor.json").exists());
	let aside: Vec<_> = env.leftovers();
	assert_eq!(aside.len(), 1);
	assert!(aside[0].starts_with("it.qursor.locus.bak-"));
}

#[test]
fn failures_leave_nothing_behind() {
	for keys in [
		Keys { fail_set: true, ..Keys::with_old(b"k") },
		Keys { corrupt_readback: true, ..Keys::with_old(b"k") },
	] {
		let env = Env::new();
		drop(env.seed());
		let before = Env::snapshot(&env.src());
		let web_before = Env::snapshot(&env.local.join(FROM));

		assert!(env.run(&keys).is_err());

		assert!(!env.dst().exists());
		assert!(!env.local.join(TO).join("EBWebView").exists());
		assert!(env.leftovers().is_empty());
		assert!(!keys.has(TO), "a credential was left behind");
		assert_eq!(Env::snapshot(&env.src()), before);
		assert_eq!(Env::snapshot(&env.local.join(FROM)), web_before);
	}
}

#[test]
fn the_earlier_app_still_running_is_exit_30() {
	let env = Env::new();
	drop(env.seed());
	let alive = Alive { names: vec!["qursor-core.exe (pid 1)".into()], locked: false };
	assert_eq!(run(&env.cfg(false), &Keys::default(), &alive).unwrap(), Outcome::StillRunning);
	assert!(!env.dst().exists());
	assert!(env.leftovers().is_empty());
}

#[test]
fn dry_run_changes_nothing() {
	let env = Env::new();
	drop(env.seed());
	let before = (Env::snapshot(&env.appdata), Env::snapshot(&env.local));
	let keys = Keys::with_old(b"k");

	assert_eq!(run(&env.cfg(true), &keys, &Alive::none()).unwrap(), Outcome::Migrated);

	assert_eq!((Env::snapshot(&env.appdata), Env::snapshot(&env.local)), before);
	assert!(!keys.has(TO));
	assert!(!env.local.join(TO).exists());
}

/// Touches the real Credential Manager under a throwaway service name.
#[test]
#[ignore = "writes to the machine's keychain"]
fn the_real_keychain_round_trips() {
	let service = "it.qursor.locus-migrate-test";
	let keys = OsKeychain;
	keys.delete(service).unwrap();
	assert_eq!(keys.get(service).unwrap(), None);
	keys.set(service, b"secret").unwrap();
	assert_eq!(keys.get(service).unwrap().unwrap(), b"secret");
	keys.delete(service).unwrap();
	assert_eq!(keys.get(service).unwrap(), None);
}

fn paths_of(db: &Path) -> Vec<String> {
	let conn = Connection::open(db).unwrap();
	let mut stmt = conn.prepare("SELECT real_path FROM projects ORDER BY rowid").unwrap();
	stmt.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
}

#[test]
fn rewrite_ignores_case_on_windows_and_siblings_and_user_content_stay() {
	let env = Env::new();
	let conn = env.seed();
	let servers = env.src().join("servers");
	let upper = servers.to_string_lossy().to_uppercase();
	let sibling = format!("{}-old{}x", servers.display(), std::path::MAIN_SEPARATOR);
	let user = format!(r"C:\work\{}\servers\mine", FROM);
	conn.execute_batch(&format!(
		"{} {} {}",
		project(&format!("{upper}{}srv9", std::path::MAIN_SEPARATOR)),
		project(&sibling),
		project(&user)
	))
	.unwrap();
	drop(conn);
	assert_eq!(env.run(&Keys::default()).unwrap(), Outcome::Migrated);
	let paths = paths_of(&env.dst().join("locus.db"));
	let moved = env.dst().join("servers").join("srv9").to_string_lossy().into_owned();
	assert_eq!(paths[0], if cfg!(windows) { moved } else { format!("{upper}/srv9") });
	assert_eq!(paths[1], sibling);
	assert_eq!(paths[2], user);
}

#[test]
fn a_junction_or_symlink_is_skipped_not_followed() {
	let env = Env::new();
	drop(env.seed());
	let outside = env.appdata.join("outside");
	fs::create_dir_all(&outside).unwrap();
	fs::write(outside.join("big"), "x").unwrap();
	let link = env.src().join("servers").join("srv1").join("node_modules");
	fs::create_dir_all(link.parent().unwrap()).unwrap();
	#[cfg(windows)]
	let made = std::process::Command::new("cmd")
		.args(["/C", "mklink", "/J"])
		.arg(&link)
		.arg(&outside)
		.output()
		.map(|o| o.status.success())
		.unwrap_or(false);
	#[cfg(not(windows))]
	let made = std::os::unix::fs::symlink(&outside, &link).is_ok();
	assert!(made, "could not make a link");
	assert_eq!(env.run(&Keys::default()).unwrap(), Outcome::Migrated);
	assert!(!env.dst().join("servers/srv1/node_modules").exists());
	assert!(outside.join("big").exists());
}

#[test]
fn a_failure_after_the_data_folder_is_in_place_rolls_everything_back() {
	let env = Env::new();
	drop(env.seed());
	// The marker's name taken by a folder: the copy brings it along and the
	// marker write, the last step before the source's, fails.
	fs::create_dir_all(env.src().join("migrated-from-qursor.json")).unwrap();
	let keys = Keys::with_old(b"k");
	let before = Env::snapshot(&env.src());
	assert!(env.run(&keys).is_err());
	assert!(!env.dst().exists());
	assert!(!env.local.join(TO).join("EBWebView").exists());
	assert!(!keys.has(TO));
	assert!(!env.src().join("MIGRATED-TO-LOCUS.json").exists());
	assert!(env.leftovers().iter().all(|n| !n.contains("failed")), "{:?}", env.leftovers());
	assert_eq!(Env::snapshot(&env.src()), before);

	fs::remove_dir(env.src().join("migrated-from-qursor.json")).unwrap();
	assert_eq!(env.run(&keys).unwrap(), Outcome::Migrated);
}

#[test]
fn a_different_key_under_the_new_service_is_replaced_and_restored_on_failure() {
	let env = Env::new();
	drop(env.seed());
	let keys = Keys::with_old(b"old");
	keys.map.lock().unwrap().insert(TO.into(), b"new".to_vec());
	assert_eq!(env.run(&keys).unwrap(), Outcome::Migrated);
	assert_eq!(keys.get(TO).unwrap().unwrap(), b"old");

	let env = Env::new();
	drop(env.seed());
	let keys = Keys { corrupt_readback: true, ..Keys::with_old(b"old") };
	keys.map.lock().unwrap().insert(TO.into(), b"new".to_vec());
	assert!(env.run(&keys).is_err());
	assert_eq!(keys.map.lock().unwrap().get(TO).unwrap(), b"new");
}

#[test]
fn a_locked_webview_profile_counts_as_the_app_running() {
	let env = Env::new();
	drop(env.seed());
	fs::write(env.local.join(FROM).join("EBWebView").join("lockfile"), "").unwrap();
	let alive = Alive { names: vec![], locked: true };
	assert_eq!(run(&env.cfg(false), &Keys::default(), &alive).unwrap(), Outcome::StillRunning);
	assert!(!env.dst().exists());
}

#[test]
fn dry_run_leaves_a_wal_mode_empty_target_untouched() {
	let env = Env::new();
	drop(env.seed());
	fs::create_dir_all(env.dst()).unwrap();
	let target = Connection::open(env.dst().join("locus.db")).unwrap();
	target
		.execute_batch("PRAGMA journal_mode = WAL; CREATE TABLE projects (id INTEGER); CREATE TABLE sessions (id INTEGER);")
		.unwrap();
	drop(target);
	let before = fs::read_dir(env.dst()).unwrap().count();
	let bytes = Env::snapshot(&env.dst());
	assert_eq!(run(&env.cfg(true), &Keys::default(), &Alive::none()).unwrap(), Outcome::Migrated);
	assert_eq!(fs::read_dir(env.dst()).unwrap().count(), before);
	assert_eq!(Env::snapshot(&env.dst()), bytes);
}

#[test]
fn intelligence_evidence_ids_are_recomputed_with_their_references() {
	let env = Env::new();
	let writer = env.seed();
	writer
		.execute_batch(&format!(
			"{} INSERT INTO improvement_evidence(id, project_id, session_id, source_agent, signal_type, locator_json, fingerprint, observed_at)
			   VALUES ('old-id', 'p1', 's1', 'claude', 'tool_failure', '{{}}', 'fp', 0);
			 INSERT INTO intelligence_runs(id, project_id, state, started_at) VALUES ('r1', 'p1', 'completed', 0);
			 INSERT INTO improvement_candidates(id, project_id, dedupe_key, problem_kind, action_kind, title, problem, recommendation, rationale, created_at, updated_at)
			   VALUES ('c1', 'p1', 'k', 'workflow_hint', 'manual_followup', 't', 'p', 'r', 'r', 0, 0);
			 INSERT INTO intelligence_run_evidence VALUES ('r1', 'old-id');
			 INSERT INTO improvement_candidate_evidence VALUES ('c1', 'old-id');",
			project("p1"),
		))
		.unwrap();

	assert_eq!(env.run(&Keys::with_old(b"k")).unwrap(), Outcome::Migrated);

	// The same literal evidence.rs pins for evidence_id("p1", "s1", "fp").
	let pinned = "e86c09da-a062-5f15-9bce-4970115bcebb";
	let db = env.dst().join("locus.db");
	let conn = Connection::open(&db).unwrap();
	for sql in [
		"SELECT id FROM improvement_evidence",
		"SELECT evidence_id FROM intelligence_run_evidence",
		"SELECT evidence_id FROM improvement_candidate_evidence",
	] {
		assert_eq!(conn.query_row(sql, [], |r| r.get::<_, String>(0)).unwrap(), pinned, "{sql}");
	}
	assert_eq!(count(&db, "SELECT COUNT(*) FROM pragma_foreign_key_check"), 0);
}
