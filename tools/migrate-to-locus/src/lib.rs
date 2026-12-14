//! One-time migration of an earlier install to Locus (ADR-0156 §4, README).
//! Copies, never moves: the earlier data folder is changed only by the WAL
//! checkpoint and the marker. Every step that creates something records how to
//! undo it, and a failure undoes them all.

mod os;

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf, MAIN_SEPARATOR};
use std::sync::Mutex;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use anyhow::{anyhow, bail, Context, Result};
use rusqlite::{Connection, OpenFlags};

pub use os::{OsKeychain, OsProcesses};

pub const DEFAULT_FROM_ID: &str = "it.qursor.ide";
pub const DEFAULT_TO_ID: &str = "it.qursor.locus";
/// The user name of the vault key's entry, under both services.
pub const KEYCHAIN_USER: &str = "ssh-vault-key";
const FROM_DB: &str = "factorai.db";
const TO_DB: &str = "locus.db";
const DST_MARKER: &str = "migrated-from-qursor.json";
const SRC_MARKER: &str = "MIGRATED-TO-LOCUS.json";
/// Runtime files of the core: they name a process that no longer exists.
const SKIP_DATA: [&str; 5] =
	["factorai.db", "factorai.db-wal", "factorai.db-shm", "core/core.json", "core/core.lock"];
/// Caches WebView2 rebuilds; the rest of the profile carries the logins.
const SKIP_WEBVIEW: [&str; 6] = [
	"Default/Cache",
	"Default/Code Cache",
	"Default/GPUCache",
	"GrShaderCache",
	"ShaderCache",
	"Crashpad",
];
/// Tables and columns that hold a project folder. A path the app made for a
/// server agent is rewritten in these, in the copy only (ADR-0156 §5).
const PATH_COLUMNS: [(&str, &str); 5] = [
	("projects", "real_path"),
	("discovered_projects", "real_path"),
	("sessions", "cwd"),
	("sessions", "last_cwd"),
	("session_worktrees", "path"),
];
const COUNTED_TABLES: [&str; 3] = ["projects", "sessions", "messages"];

/// The vault key's home. A trait so tests run without a real keychain.
pub trait KeyStore {
	fn get(&self, service: &str) -> Result<Option<Vec<u8>>>;
	fn set(&self, service: &str, key: &[u8]) -> Result<()>;
	fn delete(&self, service: &str) -> Result<()>;
}

/// The earlier app's processes still alive, described for the log.
pub trait Processes {
	fn running(&self) -> Result<Vec<String>>;
	/// Whether another process holds the WebView2 profile's `lockfile` open.
	fn profile_locked(&self, lockfile: &Path) -> bool;
}

pub struct Config {
	pub appdata: PathBuf,
	pub localappdata: PathBuf,
	pub from_id: String,
	pub to_id: String,
	/// The earlier install folder, whose processes must be gone.
	pub install_dir: Option<PathBuf>,
	pub dry_run: bool,
	pub wait: Duration,
	pub log: PathBuf,
}

/// The exit codes the installer reads (ADR-0156 §4). Anything else is a failure.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Outcome {
	Migrated,
	NothingToMigrate,
	AlreadyDone,
	TargetHasData,
	StillRunning,
}

impl Outcome {
	pub fn code(self) -> i32 {
		match self {
			Outcome::Migrated => 0,
			Outcome::NothingToMigrate => 10,
			Outcome::AlreadyDone => 11,
			Outcome::TargetHasData => 20,
			Outcome::StillRunning => 30,
		}
	}
}

struct Log(Option<Mutex<fs::File>>);

impl Log {
	fn open(path: &Path, dry_run: bool) -> Result<Log> {
		if dry_run {
			return Ok(Log(None));
		}
		if let Some(dir) = path.parent() {
			fs::create_dir_all(dir).with_context(|| format!("create {}", dir.display()))?;
		}
		let file = fs::OpenOptions::new()
			.create(true)
			.append(true)
			.open(path)
			.with_context(|| format!("open {}", path.display()))?;
		Ok(Log(Some(Mutex::new(file))))
	}

	fn line(&self, msg: impl AsRef<str>) {
		let msg = msg.as_ref();
		println!("{msg}");
		if let Some(Ok(mut f)) = self.0.as_ref().map(|f| f.lock()) {
			// A log that cannot be written must not stop the migration.
			let _ = writeln!(f, "[{}] {msg}", now());
		}
	}
}

fn now() -> u64 {
	SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

struct Paths {
	src_data: PathBuf,
	dst_data: PathBuf,
	src_db: PathBuf,
	dst_db: PathBuf,
	stage_data: PathBuf,
	src_web: PathBuf,
	dst_local: PathBuf,
	stage_local: PathBuf,
}

impl Paths {
	fn new(cfg: &Config) -> Paths {
		let src_data = cfg.appdata.join(&cfg.from_id);
		let dst_data = cfg.appdata.join(&cfg.to_id);
		Paths {
			src_db: src_data.join(FROM_DB),
			dst_db: dst_data.join(TO_DB),
			stage_data: cfg.appdata.join(format!("{}.migrating", cfg.to_id)),
			src_web: cfg.localappdata.join(&cfg.from_id).join("EBWebView"),
			dst_local: cfg.localappdata.join(&cfg.to_id),
			stage_local: cfg.localappdata.join(format!("{}.migrating", cfg.to_id)),
			src_data,
			dst_data,
		}
	}
}

/// What a failure has to undo, in the order it was done.
#[derive(Default)]
struct Undo {
	staging: Vec<PathBuf>,
	/// `(original, set aside as)`
	aside: Vec<(PathBuf, PathBuf)>,
	/// Renamed into place by the commit.
	committed: Vec<PathBuf>,
	/// `(service, the value it held before, if any)`
	credential: Option<(String, Option<Vec<u8>>)>,
	src_marker: Option<PathBuf>,
}

impl Undo {
	fn rollback(&self, keys: &dyn KeyStore, log: &Log) {
		let report = |what: String, r: std::io::Result<()>| {
			if let Err(e) = r {
				log.line(format!("rollback: {what}: {e}"));
			}
		};
		if let Some(m) = &self.src_marker {
			report(format!("remove {}", m.display()), fs::remove_file(m));
		}
		if let Some((service, previous)) = &self.credential {
			let undone = match previous {
				Some(old) => keys.set(service, old),
				None => keys.delete(service),
			};
			if let Err(e) = undone {
				log.line(format!("rollback: restore credential {service}: {e}"));
			}
		}
		for p in &self.committed {
			if !p.exists() {
				continue;
			}
			// Renamed first, which is atomic: the final name is free at once, and a
			// folder that cannot be deleted entirely is left under a name that says so.
			let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
			let failed = p.with_file_name(format!("{name}.failed-{}", now()));
			match fs::rename(p, &failed) {
				Ok(()) => {
					if let Err(e) = fs::remove_dir_all(&failed) {
						log.line(format!("rollback: remove {}: {e}", failed.display()));
					}
				}
				Err(e) => log.line(format!("rollback: rename {}: {e}", p.display())),
			}
		}
		for p in &self.staging {
			if p.exists() {
				report(format!("remove {}", p.display()), fs::remove_dir_all(p));
			}
		}
		for (orig, bak) in self.aside.iter().rev() {
			report(format!("restore {}", orig.display()), fs::rename(bak, orig));
		}
	}
}

pub fn run(cfg: &Config, keys: &dyn KeyStore, procs: &dyn Processes) -> Result<Outcome> {
	let log = Log::open(&cfg.log, cfg.dry_run)?;
	let p = Paths::new(cfg);
	let tag = if cfg.dry_run { "dry-run: " } else { "" };
	log.line(format!("{tag}migrate {} -> {}", cfg.from_id, cfg.to_id));

	if p.dst_data.join(DST_MARKER).exists() || p.src_data.join(SRC_MARKER).exists() {
		log.line("a marker says the migration already ran");
		return Ok(Outcome::AlreadyDone);
	}
	if !p.src_db.is_file() {
		log.line(format!("nothing to migrate: no {}", p.src_db.display()));
		return Ok(Outcome::NothingToMigrate);
	}
	let set_aside = p.dst_data.exists();
	if set_aside && target_has_data(&p.dst_db)? {
		log.line(format!("{} holds projects or sessions: left untouched", p.dst_data.display()));
		return Ok(Outcome::TargetHasData);
	}

	let deadline = Instant::now() + cfg.wait;
	loop {
		let mut alive = procs.running()?;
		let lockfile = p.src_web.join("lockfile");
		if lockfile.exists() && procs.profile_locked(&lockfile) {
			alive.push(format!("the WebView2 profile is in use ({})", lockfile.display()));
		}
		if alive.is_empty() {
			break;
		}
		log.line(format!("the earlier app is running: {}", alive.join(", ")));
		if cfg.dry_run || Instant::now() >= deadline {
			return Ok(Outcome::StillRunning);
		}
		std::thread::sleep(Duration::from_millis(500).min(cfg.wait));
	}

	if cfg.dry_run {
		report_plan(cfg, &p, keys, set_aside, &log)?;
		return Ok(Outcome::Migrated);
	}

	let mut undo = Undo::default();
	match migrate(cfg, &p, keys, &log, &mut undo, set_aside) {
		Ok(()) => {
			log.line("migrated");
			Ok(Outcome::Migrated)
		}
		Err(e) => {
			log.line(format!("failed: {e:#}; rolling back"));
			undo.rollback(keys, &log);
			Err(e)
		}
	}
}

fn report_plan(
	cfg: &Config,
	p: &Paths,
	keys: &dyn KeyStore,
	set_aside: bool,
	log: &Log,
) -> Result<()> {
	let size = |f: PathBuf| fs::metadata(f).map(|m| m.len()).unwrap_or(0);
	log.line(format!(
		"would checkpoint and copy {} ({} bytes, wal {} bytes) to {}",
		p.src_db.display(),
		size(p.src_db.clone()),
		size(p.src_data.join(format!("{FROM_DB}-wal"))),
		p.stage_data.join(TO_DB).display()
	));
	if set_aside {
		log.line(format!("would set aside the empty {}", p.dst_data.display()));
	}
	log.line(format!("would copy {} except {}", p.src_data.display(), SKIP_DATA.join(", ")));
	log.line(format!(
		"would rewrite server-agent project paths under {}",
		servers_dir(&p.src_data).display()
	));
	log.line("would recompute the Intelligence evidence ids the app minted");
	if p.src_web.is_dir() {
		log.line(format!("would copy {} except its caches", p.src_web.display()));
	} else {
		log.line("no WebView2 profile to copy");
	}
	let old = keys.get(&cfg.from_id)?.is_some();
	let new = keys.get(&cfg.to_id)?.is_some();
	log.line(match (old, new) {
		(true, false) => format!("would copy the vault key to {}", cfg.to_id),
		(true, true) => format!("{} already has a vault key: left as it is", cfg.to_id),
		(false, _) => format!("no vault key under {}", cfg.from_id),
	});
	log.line(format!(
		"would write markers in {} and {}",
		p.dst_data.display(),
		p.src_data.display()
	));
	log.line("dry-run: nothing was changed");
	Ok(())
}

fn migrate(
	cfg: &Config,
	p: &Paths,
	keys: &dyn KeyStore,
	log: &Log,
	undo: &mut Undo,
	set_aside: bool,
) -> Result<()> {
	let ts = now();
	if set_aside {
		let bak = cfg.appdata.join(format!("{}.bak-{ts}", cfg.to_id));
		fs::rename(&p.dst_data, &bak)
			.with_context(|| format!("set aside {}", p.dst_data.display()))?;
		undo.aside.push((p.dst_data.clone(), bak.clone()));
		log.line(format!("set aside the empty {} as {}", p.dst_data.display(), bak.display()));
	}

	for stage in [&p.stage_data, &p.stage_local] {
		if stage.exists() {
			fs::remove_dir_all(stage).with_context(|| format!("clear {}", stage.display()))?;
		}
	}
	fs::create_dir_all(&p.stage_data)?;
	undo.staging.push(p.stage_data.clone());
	undo.staging.push(p.stage_local.clone());

	let stage_db = p.stage_data.join(TO_DB);
	copy_database(&p.src_db, &stage_db, log)?;
	let copied = copy_tree(&p.src_data, &p.stage_data, &|rel| skipped(rel, &SKIP_DATA), log)?;
	log.line(format!("copied {copied} files from {}", p.src_data.display()));

	let old_dir = servers_dir(&p.src_data);
	let new_dir = servers_dir(&p.dst_data);
	let rewritten = rewrite_paths(&stage_db, &old_dir, &new_dir)?;
	log.line(format!("rewrote {rewritten} server-agent project paths"));
	let ids = rewrite_evidence_ids(&stage_db)?;
	log.line(format!("recomputed {ids} Intelligence evidence ids"));

	let web = p.stage_local.join("EBWebView");
	if p.src_web.is_dir() {
		let n = copy_tree_into(&p.src_web, &web, &|rel| skipped(rel, &SKIP_WEBVIEW), log)?;
		log.line(format!("copied {n} WebView2 files"));
	}

	copy_key(cfg, keys, log, undo)?;

	let marker = serde_json::json!({
		"from": cfg.from_id, "to": cfg.to_id, "at": ts, "tool": env!("CARGO_PKG_VERSION"),
	});
	let marker = serde_json::to_string_pretty(&marker)?;

	// Commit. The marker that says "done" is written last, after everything it
	// vouches for is in place; any failure before it rolls the lot back.
	fs::rename(&p.stage_data, &p.dst_data).context("move the data folder into place")?;
	undo.committed.push(p.dst_data.clone());
	if web.is_dir() {
		fs::create_dir_all(&p.dst_local)?;
		let dst_web = p.dst_local.join("EBWebView");
		if dst_web.exists() {
			let bak = p.dst_local.join(format!("EBWebView.bak-{ts}"));
			fs::rename(&dst_web, &bak).context("set aside the WebView2 profile")?;
			undo.aside.push((dst_web.clone(), bak));
		}
		fs::rename(&web, &dst_web).context("move the WebView2 profile into place")?;
		undo.committed.push(dst_web);
	}
	fs::write(p.dst_data.join(DST_MARKER), &marker)
		.context("write the marker in the new data folder")?;
	let src_marker = p.src_data.join(SRC_MARKER);
	undo.src_marker = Some(src_marker.clone());
	fs::write(&src_marker, &marker).context("write the marker in the earlier data folder")?;
	if p.stage_local.exists() {
		if let Err(e) = fs::remove_dir_all(&p.stage_local) {
			log.line(format!("could not remove {}: {e}", p.stage_local.display()));
		}
	}
	Ok(())
}

fn servers_dir(data: &Path) -> PathBuf {
	data.join("servers")
}

/// Rows in `projects` or `sessions`; no database, or neither table, is empty.
fn target_has_data(db: &Path) -> Result<bool> {
	if !db.is_file() {
		return Ok(false);
	}
	// Without a log beside it the file is read as it is: an immutable open does
	// not create `-wal` or `-shm`, so looking at the target changes nothing.
	let wal = PathBuf::from(format!("{}-wal", db.display()));
	let conn = if wal.exists() {
		Connection::open_with_flags(db, OpenFlags::SQLITE_OPEN_READ_ONLY)
	} else {
		Connection::open_with_flags(
			immutable_uri(db),
			OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_URI,
		)
	}
	.with_context(|| format!("open {}", db.display()))?;
	for table in ["projects", "sessions"] {
		if table_count(&conn, table)?.unwrap_or(0) > 0 {
			return Ok(true);
		}
	}
	Ok(false)
}

/// `file:///C:/x/y.db?immutable=1`, with everything but unreserved characters escaped.
fn immutable_uri(db: &Path) -> String {
	let path = db.to_string_lossy().replace('\\', "/");
	let mut out = String::from(if path.starts_with('/') { "file:" } else { "file:///" });
	for b in path.bytes() {
		if b.is_ascii_alphanumeric() || b"-._~/:".contains(&b) {
			out.push(b as char);
		} else {
			out.push_str(&format!("%{b:02X}"));
		}
	}
	out.push_str("?immutable=1");
	out
}

fn table_count(conn: &Connection, table: &str) -> Result<Option<i64>> {
	let exists: bool = conn.query_row(
		"SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1)",
		[table],
		|r| r.get(0),
	)?;
	if !exists {
		return Ok(None);
	}
	Ok(Some(conn.query_row(&format!("SELECT COUNT(*) FROM \"{table}\""), [], |r| r.get(0))?))
}

fn meta_rows(conn: &Connection) -> Result<Option<Vec<String>>> {
	if table_count(conn, "_meta")?.is_none() {
		return Ok(None);
	}
	let mut stmt = conn.prepare("SELECT key || '=' || value FROM _meta ORDER BY key")?;
	let rows = stmt.query_map([], |r| r.get::<_, String>(0))?.collect::<Result<Vec<_>, _>>()?;
	Ok(Some(rows))
}

/// Checkpoint, `VACUUM INTO`, then check the copy against the source.
fn copy_database(src: &Path, dst: &Path, log: &Log) -> Result<()> {
	let source = Connection::open(src).with_context(|| format!("open {}", src.display()))?;
	// Busy (a reader holds the log) is reported in the row, not as an error, and
	// `VACUUM INTO` reads the log either way.
	source.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(()))?;
	let target = dst.to_str().ok_or_else(|| anyhow!("{} is not UTF-8", dst.display()))?;
	source.execute("VACUUM INTO ?1", [target])?;

	let copy = Connection::open(dst)?;
	let check: String = copy.query_row("PRAGMA integrity_check", [], |r| r.get(0))?;
	if check != "ok" {
		bail!("integrity_check of the copy: {check}");
	}
	for table in COUNTED_TABLES {
		let (a, b) = (table_count(&source, table)?, table_count(&copy, table)?);
		if a != b {
			bail!("{table}: {a:?} rows in the source, {b:?} in the copy");
		}
		log.line(format!("{table}: {} rows", a.unwrap_or(0)));
	}
	if meta_rows(&source)? != meta_rows(&copy)? {
		bail!("_meta differs between the source and the copy");
	}
	Ok(())
}

/// The ways the earlier servers folder may be written in the database: as the
/// app joined it, and canonicalised without the verbatim prefix.
fn old_forms(old_dir: &Path) -> Vec<String> {
	let mut forms = vec![old_dir.to_string_lossy().into_owned()];
	if let Ok(real) = fs::canonicalize(old_dir) {
		let real = real.to_string_lossy();
		let real = real.strip_prefix(r"\\?\").unwrap_or(&real).to_string();
		if !forms.contains(&real) {
			forms.push(real);
		}
	}
	forms
}

/// Rows whose path is the servers folder or inside it, under the earlier id.
/// Windows paths differ by case only, so there the match ignores it; the
/// separator after `servers` is required, so a sibling `servers-old` is not it.
fn rewrite_paths(db: &Path, old_dir: &Path, new_dir: &Path) -> Result<usize> {
	let conn = Connection::open(db)?;
	let new = new_dir.to_string_lossy().into_owned();
	let fold = |c: &str| if cfg!(windows) { format!("lower({c})") } else { c.to_string() };
	let mut total = 0;
	for (table, column) in PATH_COLUMNS {
		let has: bool = conn.query_row(
			"SELECT EXISTS(SELECT 1 FROM pragma_table_info(?1) WHERE name = ?2)",
			[table, column],
			|r| r.get(0),
		)?;
		if !has {
			continue;
		}
		for old in old_forms(old_dir) {
			let prefix = format!("{old}{MAIN_SEPARATOR}");
			let col = format!("\"{column}\"");
			total += conn.execute(
				&format!(
					"UPDATE \"{table}\" SET {col} = ?3 || substr({col}, length(?1) + 1) \
					 WHERE {} = {} OR {} = {}",
					fold(&col),
					fold("?1"),
					fold(&format!("substr({col}, 1, length(?2))")),
					fold("?2"),
				),
				[&old, &prefix, &new],
			)?;
		}
	}
	Ok(total)
}

/// The app's `evidence_id` with the Locus domain: a v5-shaped uuid over
/// sha256 of `locus-evidence-v1|project|session|fingerprint`.
fn evidence_id(project: &str, session: &str, fingerprint: &str) -> String {
	use sha2::{Digest, Sha256};
	let digest =
		Sha256::digest(format!("locus-evidence-v1|{project}|{session}|{fingerprint}").as_bytes());
	let mut b = [0u8; 16];
	b.copy_from_slice(&digest[..16]);
	b[6] = (b[6] & 0x0f) | 0x50;
	b[8] = (b[8] & 0x3f) | 0x80;
	let h: String = b.iter().map(|x| format!("{x:02x}")).collect();
	format!("{}-{}-{}-{}-{}", &h[..8], &h[8..12], &h[12..16], &h[16..20], &h[20..])
}

/// Evidence ids are derived from the project, session and fingerprint, under a
/// domain string that changed; left as they are, a new run would find the same
/// observation under a new id and hit the UNIQUE(project, session, fingerprint)
/// constraint. Foreign keys are switched off here, so the parent and
/// both child tables are rewritten in one transaction and then checked.
fn rewrite_evidence_ids(db: &Path) -> Result<usize> {
	let mut conn = Connection::open(db)?;
	if table_count(&conn, "improvement_evidence")?.is_none() {
		return Ok(0);
	}
	// The bundled SQLite enforces foreign keys by default; ids change in three tables.
	conn.pragma_update(None, "foreign_keys", "OFF")?;
	let rows: Vec<(String, String, String, String)> = {
		let mut stmt = conn
			.prepare("SELECT id, project_id, session_id, fingerprint FROM improvement_evidence")?;
		let rows = stmt
			.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
			.collect::<rusqlite::Result<_>>()?;
		rows
	};
	let children: Vec<&str> = ["intelligence_run_evidence", "improvement_candidate_evidence"]
		.into_iter()
		.filter(|t| matches!(table_count(&conn, t), Ok(Some(_))))
		.collect();
	let tx = conn.transaction()?;
	tx.execute("CREATE TEMP TABLE evidence_ids (old TEXT PRIMARY KEY, new TEXT NOT NULL)", [])?;
	let mut n = 0;
	for (old, project, session, fingerprint) in &rows {
		let new = evidence_id(project, session, fingerprint);
		if *old != new {
			tx.execute("INSERT INTO evidence_ids VALUES (?1, ?2)", [old, &new])?;
			n += 1;
		}
	}
	tx.execute(
		"UPDATE improvement_evidence SET id = (SELECT new FROM evidence_ids WHERE old = id) \
		 WHERE id IN (SELECT old FROM evidence_ids)",
		[],
	)?;
	for table in &children {
		tx.execute(
			&format!(
				"UPDATE \"{table}\" SET evidence_id = (SELECT new FROM evidence_ids WHERE old = evidence_id) \
				 WHERE evidence_id IN (SELECT old FROM evidence_ids)"
			),
			[],
		)?;
	}
	tx.execute("DROP TABLE evidence_ids", [])?;
	tx.commit()?;
	// Only the tables this rewrite touched: an orphan elsewhere is the user's, not ours.
	for table in &children {
		let broken: i64 = conn.query_row(
			&format!("SELECT COUNT(*) FROM pragma_foreign_key_check('{table}')"),
			[],
			|r| r.get(0),
		)?;
		if broken != 0 {
			bail!("the evidence id rewrite left {broken} broken foreign keys in {table}");
		}
	}
	Ok(n)
}

fn rel_key(rel: &Path) -> String {
	rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

fn skipped(rel: &Path, list: &[&str]) -> bool {
	let key = rel_key(rel);
	list.iter().any(|s| s.eq_ignore_ascii_case(&key))
}

fn copy_tree(src: &Path, dst: &Path, skip: &dyn Fn(&Path) -> bool, log: &Log) -> Result<usize> {
	copy_dir(src, dst, Path::new(""), skip, log)
}

fn copy_tree_into(
	src: &Path,
	dst: &Path,
	skip: &dyn Fn(&Path) -> bool,
	log: &Log,
) -> Result<usize> {
	fs::create_dir_all(dst)?;
	copy_dir(src, dst, Path::new(""), skip, log)
}

/// Links are never followed: a junction (a pnpm `node_modules`, say) cannot be
/// read with `fs::copy`, and one that points outside the folder is not its data.
fn copy_dir(
	src: &Path,
	dst: &Path,
	rel: &Path,
	skip: &dyn Fn(&Path) -> bool,
	log: &Log,
) -> Result<usize> {
	let mut n = 0;
	for entry in fs::read_dir(src.join(rel)).with_context(|| format!("read {}", src.display()))? {
		let entry = entry?;
		let rel = rel.join(entry.file_name());
		if skip(&rel) {
			continue;
		}
		let to = dst.join(&rel);
		let kind = entry.file_type()?;
		if kind.is_symlink() {
			log.line(format!("skipped the link {}", entry.path().display()));
		} else if kind.is_dir() {
			fs::create_dir_all(&to)?;
			n += copy_dir(src, dst, &rel, skip, log)?;
		} else {
			fs::copy(entry.path(), &to)
				.with_context(|| format!("copy {}", entry.path().display()))?;
			n += 1;
		}
	}
	Ok(n)
}

/// The vault key, copied only when the new entry is empty, then read back.
fn copy_key(cfg: &Config, keys: &dyn KeyStore, log: &Log, undo: &mut Undo) -> Result<()> {
	let Some(key) = keys.get(&cfg.from_id)? else {
		log.line(format!("no vault key under {}", cfg.from_id));
		return Ok(());
	};
	let previous = keys.get(&cfg.to_id)?;
	if previous.as_deref() == Some(key.as_slice()) {
		log.line(format!("{} already has this vault key", cfg.to_id));
		return Ok(());
	}
	if previous.is_some() {
		log.line(format!("{} holds another vault key: replaced by the earlier one", cfg.to_id));
	}
	// Recorded first: a set that fails half-way must still be undone.
	undo.credential = Some((cfg.to_id.clone(), previous));
	keys.set(&cfg.to_id, &key)?;
	if keys.get(&cfg.to_id)?.as_deref() != Some(key.as_slice()) {
		bail!("the vault key read back from {} is not the one written", cfg.to_id);
	}
	log.line(format!("copied the vault key to {}", cfg.to_id));
	Ok(())
}
