//! Structured desktop turns (F54, ADR-0165).
mod acp;
mod attachments;
mod checkpoints;
mod claude;
mod codex;
mod context;
mod permissions;
pub mod persistence;
mod rpc;
mod steering;

use crate::services::{
	agent_cli, profiles, settings,
	usage::{antigravity, child_guard::KillOnDrop},
};
use crate::{
	agents,
	db::Db,
	error::{AppError, AppResult},
	state::AppState,
};
use anyhow::{ensure, Context};
use attachments::Attachment;
use locus_core::services::redact::redact;
use parking_lot::Mutex;
use permissions::{Approval, Pending};
use rpc::Rpc;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::Arc;
use tauri::{ipc::Channel, State};

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider {
	Claude,
	Codex,
	Opencode,
	Antigravity,
}

#[derive(Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Mode {
	#[default]
	#[serde(alias = "ask")]
	Plan,
	#[serde(alias = "edit")]
	Auto,
	Full,
}

#[derive(Deserialize)]
pub struct Selection {
	provider: Provider,
	model: String,
	effort: String,
}
#[derive(Serialize, Default)]
pub struct Model {
	id: String,
	name: String,
	efforts: Vec<String>,
}
#[derive(Deserialize)]
pub struct Message {
	provider: Provider,
	role: String,
	text: String,
}
#[derive(Clone, Copy, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Usage {
	limit: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	used: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	input_tokens: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	output_tokens: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	cache_read_tokens: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	cache_write_tokens: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	reasoning_tokens: Option<u64>,
	#[serde(skip_serializing_if = "Option::is_none")]
	replay_bytes: Option<usize>,
	#[serde(skip_serializing_if = "Option::is_none")]
	replay_messages: Option<usize>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Chunk {
	Accepted { text: String },
	Approval { approval: Approval },
	Text { text: String },
	Tool { text: String },
	Status { text: String },
	Image { attachment: Attachment },
	Usage { usage: Usage },
}

#[derive(Default)]
struct Answer {
	checkpoint: Option<String>,
	session_id: Option<String>,
	steers: String,
	text: String,
	images: Vec<Attachment>,
	usage: Option<Usage>,
}

struct Prompt {
	compact: bool,
	native: bool,
	resume: Option<String>,
	text: String,
	images: Vec<Attachment>,
}

type ChildProcess = Arc<Mutex<Option<KillOnDrop>>>;

#[derive(Default)]
struct Slot {
	cancelled: bool,
	child: ChildProcess,
	pending: Option<Pending>,
	steering: Option<steering::LiveTurn>,
	workspace: Option<(std::path::PathBuf, Mode, String)>,
}
impl Slot {
	fn cancel(&mut self) -> ChildProcess {
		self.cancelled = true;
		self.pending = None;
		self.steering = None;
		self.child.clone()
	}
}
type Children = HashMap<String, Slot>;
#[derive(Default, Clone)]
pub struct Processes(Arc<Mutex<Children>>);
impl Processes {
	fn reserve(&self, id: String) -> AppResult<Ticket> {
		let mut requests = self.0.lock();
		if uuid::Uuid::parse_str(&id).is_err() || requests.contains_key(&id) || requests.len() >= 64
		{
			return Err(AppError::Conflict("Invalid or busy chat request".into()));
		}
		requests.insert(id.clone(), Slot::default());
		Ok(Ticket {
			usage_store: None,
			autonomous: false,
			servers: Default::default(),
			processes: self.clone(),
			id,
			mode: Mode::Plan,
			folder: None,
		})
	}
	fn stop(&self, id: &str) {
		let child = self.0.lock().get_mut(id).map(Slot::cancel);
		if let Some(child) = child {
			drop(child.lock().take());
		}
	}
	pub fn active(&self) -> bool {
		self.0.lock().values().any(|slot| !slot.cancelled)
	}
	pub fn cancel_all(&self) {
		let children: Vec<_> = self.0.lock().values_mut().map(Slot::cancel).collect();
		for child in children {
			drop(child.lock().take());
		}
	}
}
struct Ticket {
	usage_store: Option<Arc<crate::services::usage::store::UsageStore>>,
	autonomous: bool,
	servers: serde_json::Map<String, serde_json::Value>,
	mode: Mode,
	folder: Option<String>,
	processes: Processes,
	id: String,
}
impl Ticket {
	fn claim_workspace(&self, cwd: &str, project: &str) -> anyhow::Result<()> {
		let path = Path::new(cwd).canonicalize().context("Workspace no longer available.")?;
		#[cfg(any(windows, target_os = "macos"))]
		let path = std::path::PathBuf::from(path.to_string_lossy().to_lowercase());
		let mut slots = self.processes.0.lock();
		let mut count = 0;
		let mut in_project = 0;
		for (dir, mode, owner) in slots.values().filter_map(|s| s.workspace.as_ref()) {
			if owner == project {
				in_project += 1;
			}
			if dir.starts_with(&path) || path.starts_with(dir) {
				ensure!(
					self.mode == Mode::Plan || *mode == Mode::Plan,
					"This workspace already has a writable turn in progress. Wait for it to finish or use Plan."
				);
				count += 1;
			}
		}
		ensure!(count < 8 && in_project < 8, "This workspace already has eight active chat turns.");
		let slot = slots.get_mut(&self.id).context("Chat cancelled.")?;
		ensure!(!slot.cancelled, "Chat cancelled.");
		slot.workspace = Some((path, self.mode, project.into()));
		Ok(())
	}
}
impl Drop for Ticket {
	fn drop(&mut self) {
		// Retain the workspace reservation until the child tree is reaped, even if Stop races with completion.
		self.processes.stop(&self.id);
		self.processes.0.lock().remove(&self.id);
	}
}

fn command(db: &Db, project: &str, provider: Provider, mode: Mode) -> anyhow::Result<Command> {
	let (binary, args, env) = match provider {
		Provider::Claude => anyhow::bail!("Claude uses a separate CLI transport."),
		Provider::Antigravity => {
			let bin =
				antigravity::binary().context("Install Antigravity CLI and sign in first.")?;
			antigravity::verify_subscription(&bin)?;
			(bin, vec!["acp"], None)
		}
		_ => {
			let (id, args) = if provider == Provider::Codex {
				let (sandbox, approval) = mode.codex_flags();
				(agents::CODEX, vec!["-s", sandbox, "-a", approval, "app-server"])
			} else {
				(agents::OPENCODE, vec!["acp", "--pure"])
			};
			let desc = agents::descriptor(id).context("Agent unavailable")?;
			let bin =
				agent_cli::find_agent_binary(desc, settings::binary_override(db, id).as_deref())
					.with_context(|| format!("Install {id} and sign in first."))?;
			let home = profiles::config_dir_for_spawn(db, id, project, None)
				.filter(|p| p.is_absolute())
				.context("Set up a local profile first.")?;
			(bin, args, Some((desc.config_dir_env, home)))
		}
	};
	let args: Vec<_> = args.into_iter().map(std::ffi::OsString::from).collect();
	let (exe, args) = agent_cli::launch_command(&binary, &args)?;
	let mut cmd = Command::new(exe);
	cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null());
	crate::services::child_env::changes_for_current_env().apply_to_command(&mut cmd);
	if provider == Provider::Opencode {
		let permission = if mode == Mode::Auto { "ask" } else { "deny" };
		cmd.env(
			"OPENCODE_CONFIG_CONTENT",
			serde_json::json!({"enabled_providers":["opencode-go"],"permission":{"*":permission,"external_directory":"deny","task":"deny"}})
				.to_string(),
		)
		.env("OPENCODE_DISABLE_AUTOUPDATE", "1");
	}
	if let Some((key, value)) = env {
		cmd.env(key, value);
	}
	for key in
		["OPENAI_API_KEY", "CODEX_API_KEY", "GEMINI_API_KEY", "GOOGLE_API_KEY", "ANTHROPIC_API_KEY"]
	{
		cmd.env_remove(key);
	}
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
	}
	#[cfg(unix)]
	{
		use std::os::unix::process::CommandExt;
		cmd.process_group(0);
	}
	Ok(cmd)
}

fn local_folder(raw: &str) -> anyhow::Result<String> {
	let path = Path::new(raw);
	ensure!(
		path.is_absolute() && !raw.starts_with("//") && !raw.starts_with("\\\\"),
		"Choose an absolute local folder."
	);
	let canonical = dunce::canonicalize(path).context("The selected folder is unavailable.")?;
	#[cfg(windows)]
	{
		use std::path::{Component, Prefix};
		ensure!(
			matches!(canonical.components().next(),Some(Component::Prefix(prefix)) if matches!(prefix.kind(),Prefix::Disk(_)|Prefix::VerbatimDisk(_))),
			"Choose a local folder."
		);
	}
	ensure!(canonical.is_dir(), "Choose a local directory.");
	Ok(canonical.to_str().context("Invalid local folder name.")?.to_owned())
}

fn workspace(root: String, requested: Option<&str>) -> anyhow::Result<String> {
	let Some(raw) = requested else { return Ok(root) };
	let wanted = local_folder(raw)?;
	let root = dunce::canonicalize(&root).context("Project folder unavailable.")?;
	let root = root.to_str().context("Invalid project folder.")?;
	if root == wanted {
		return Ok(wanted);
	}
	let trees = crate::services::git::worktrees(root)?;
	ensure!(
		trees.into_iter().any(|tree| tree.exists
			&& !tree.prunable
			&& dunce::canonicalize(tree.path).is_ok_and(|p| p == Path::new(&wanted))),
		"Choose an available worktree of this project."
	);
	Ok(wanted)
}

pub(super) fn chat_workspace(
	db: &Db,
	project: &str,
	folder: Option<&str>,
) -> anyhow::Result<String> {
	let cwd: String = if project.starts_with("folder-") {
		local_folder(folder.context("Select a folder first.")?)?
	} else {
		let root: String = db.with(|c| {
			Ok(c.query_row("SELECT real_path FROM projects WHERE id=?1", [project], |r| r.get(0))?)
		})?;
		workspace(root, folder)?
	};
	ensure!(
		Path::new(&cwd).is_absolute() && Path::new(&cwd).is_dir(),
		"Choose an available local project."
	);
	Ok(cwd)
}

fn run(
	db: Db,
	project: String,
	ticket: Ticket,
	selection: Selection,
	prompt: Option<Prompt>,
	stream: Option<Channel<Chunk>>,
) -> anyhow::Result<(Vec<Model>, Answer)> {
	let cwd = chat_workspace(&db, &project, ticket.folder.as_deref())?;
	ensure!(
		ticket.processes.0.lock().get(&ticket.id).is_some_and(|slot| !slot.cancelled),
		"Chat cancelled."
	);
	if prompt.is_some() {
		ticket.claim_workspace(&cwd, &project)?;
	}
	let before = if prompt.as_ref().is_some_and(|p| !p.compact) && ticket.mode != Mode::Plan {
		if let Some(channel) = &stream {
			channel
				.send(Chunk::Status { text: "Checking tracked files".into() })
				.context("Chat view closed.")?;
		}
		checkpoints::capture(&cwd).ok()
	} else {
		None
	};
	let (models, mut answer) =
		run_provider(&db, &project, &ticket, &selection, prompt.as_ref(), stream, &cwd)?;
	if let Some(snapshot) = before {
		answer.checkpoint = checkpoints::finish(snapshot).ok().flatten();
	}
	Ok((models, answer))
}
fn run_provider(
	db: &Db,
	project: &str,
	ticket: &Ticket,
	selection: &Selection,
	prompt: Option<&Prompt>,
	stream: Option<Channel<Chunk>>,
	cwd: &str,
) -> anyhow::Result<(Vec<Model>, Answer)> {
	if selection.provider == Provider::Claude {
		return claude::run(db, project, cwd, ticket, selection, prompt, stream);
	}
	if let Some(channel) = &stream {
		channel
			.send(Chunk::Status {
				text: if selection.provider == Provider::Antigravity {
					"Checking subscription"
				} else {
					"Starting CLI"
				}
				.into(),
			})
			.context("Chat view closed.")?;
	}
	let mut cmd = command(db, project, selection.provider, ticket.mode)?;
	cmd.current_dir(cwd);
	let codex_home = cmd
		.get_envs()
		.find(|(k, _)| *k == "CODEX_HOME")
		.and_then(|(_, v)| v)
		.map(std::path::PathBuf::from);
	let mut rpc = Rpc::start(cmd, ticket, stream)?;
	let result = match selection.provider {
		Provider::Codex => {
			codex::run(&mut rpc, cwd, selection, prompt, codex_home.as_deref(), &ticket.servers)
		}
		_ => acp::run(&mut rpc, cwd, selection, prompt),
	}?;
	if prompt.is_some() {
		ensure!(
			!rpc.answer.text.trim().is_empty() || !rpc.answer.images.is_empty(),
			"No response. Check the CLI account, model and quota."
		)
	}
	Ok((result, rpc.answer))
}

#[tauri::command]
pub async fn chat_models(
	state: State<'_, AppState>,
	project_id: String,
	provider: Provider,
	request_id: String,
	folder_path: Option<String>,
) -> AppResult<Vec<Model>> {
	let mut ticket = state.chat.reserve(request_id)?;
	ticket.folder = folder_path;
	let db = state.db.clone();
	super::off_main(move || {
		Ok(run(
			db,
			project_id,
			ticket,
			Selection { provider, model: String::new(), effort: String::new() },
			None,
			None,
		)?
		.0)
	})
	.await
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Turn {
	#[serde(default)]
	autonomous: bool,
	#[serde(default)]
	enabled_servers: Vec<super::agent_tools::Server>,
	#[serde(default)]
	compact: bool,
	#[serde(default)]
	native: bool,
	resume: Option<String>,
	#[serde(default)]
	mode: Mode,
	folder_path: Option<String>,
	project_id: String,
	selection: Selection,
	text: String,
	history: Vec<Message>,
	context_window: Option<usize>,
	share_history: bool,
	request_id: String,
	#[serde(default)]
	attachments: Vec<Attachment>,
}

type TurnResult = (String, String, Vec<Attachment>, Option<Usage>, Option<String>, Option<String>);

#[tauri::command]
pub async fn chat_send(
	state: State<'_, AppState>,
	turn: Turn,
	stream: Channel<Chunk>,
) -> AppResult<TurnResult> {
	if turn.mode == Mode::Full && turn.selection.provider != Provider::Codex {
		return Err(AppError::Conflict("Full Access is available only for Codex.".into()));
	}
	let mut ticket = state.chat.reserve(turn.request_id)?;
	ticket.usage_store = Some(state.usage.clone());
	ticket.mode = turn.mode;
	ticket.folder = turn.folder_path;
	let db = state.db.clone();
	super::off_main(move || {
		if turn.autonomous || turn.mode == Mode::Full {
			if !turn.autonomous || turn.mode == Mode::Plan || super::agent_tools::autonomy(&db)? != Some(true) {
				return Err(AppError::Conflict("Review chat access in Settings → Agents.".into()));
			}
			ticket.autonomous = true;
		}
		if !turn.enabled_servers.is_empty() {
			let provider = match (turn.selection.provider, turn.mode) {
				(Provider::Codex, Mode::Full) => "codex",
				(Provider::Claude, Mode::Auto) => "claude",
				_ => return Err(AppError::Conflict("MCP requires Codex Full Access or Claude Auto.".into())),
			};
			ticket.servers = super::agent_tools::resolve(&db, &turn.project_id, provider, &turn.enabled_servers)?;
		}
		let question = if turn.text.trim().is_empty() && !turn.attachments.is_empty() {
			"Review the attached material."
		} else {
			&turn.text
		};
		if question.trim().is_empty() || question.len() > 64_000 {
			return Err(AppError::InvalidInput("Enter a message up to 64 KB.".into()));
		}
		let native = turn.native && turn.attachments.is_empty() && !turn.project_id.starts_with("folder-");
		if turn.resume.is_some() && !native {
			return Err(AppError::Conflict("Resuming requires native memory without attachments.".into()));
		}
		if turn.compact && (turn.selection.provider != Provider::Codex
			|| turn.resume.is_none() || !turn.history.is_empty() || question != "/compact") {
			return Err(AppError::Conflict("Compaction requires a current Codex session with no pending history.".into()));
		}
		let mut prompt = attachments::prepare(question.to_owned(), turn.attachments)?;
		prompt.compact = turn.compact;
		prompt.native = native;
		prompt.resume = turn.resume;
		let plan = if ticket.mode == Mode::Plan {
			"Plan mode. Analyze the request and propose a concrete plan. Do not modify files, run mutating commands or implement changes.\n\n"
		} else {
			""
		};
		let replay = context::replay(
			turn.history,
			turn.selection.provider,
			turn.share_history,
			turn.context_window,
			plan.len() + prompt.text.len(),
		);
		prompt.text.insert_str(0, &replay.text);
		prompt.text.insert_str(0, plan);
		if !turn.compact && !turn.project_id.starts_with("folder-") {
			stream.send(Chunk::Accepted { text: redact(question) }).map_err(|_| AppError::Conflict("Chat view closed.".into()))?;
		}
		let (_, mut answer) =
			run(db, turn.project_id, ticket, turn.selection, Some(prompt), Some(stream))?;
		let usage = answer.usage.get_or_insert_default();
		usage.replay_bytes = Some(replay.text.len());
		usage.replay_messages = Some(replay.messages);
		let question = format!("{question}{}", answer.steers);
		Ok((redact(&question), redact(&answer.text), answer.images, answer.usage,answer.session_id,answer.checkpoint))
	})
	.await
}

#[tauri::command]
pub async fn chat_checkpoint_review(id: String) -> AppResult<serde_json::Value> {
	super::off_main(move || Ok(checkpoints::review(&id)?)).await
}
#[tauri::command]
pub async fn chat_checkpoint_restore(
	state: State<'_, AppState>,
	id: String,
	paths: Vec<String>,
) -> AppResult<()> {
	let mut ticket = state.chat.reserve(uuid::Uuid::new_v4().to_string())?;
	ticket.mode = Mode::Auto;
	super::off_main(move || {
		let cwd = checkpoints::cwd(&id)?;
		ticket.claim_workspace(&cwd, "checkpoint")?;
		checkpoints::restore(&id, &paths)?;
		Ok(())
	})
	.await
}
#[tauri::command]
pub async fn chat_steer(
	state: State<'_, AppState>,
	request_id: String,
	text: String,
) -> AppResult<()> {
	let confirmation = state.chat.steer(&request_id, text)?;
	confirmation
		.await
		.map_err(|_| AppError::Conflict("Turn ended before Codex confirmed delivery.".into()))?
}

#[tauri::command]
pub fn chat_permission(
	state: State<'_, AppState>,
	request_id: String,
	approval_id: String,
	allow: bool,
) -> AppResult<()> {
	state.chat.resolve(&request_id, &approval_id, allow)
}

#[tauri::command]
pub async fn chat_stop(state: State<'_, AppState>, request_id: String) -> AppResult<()> {
	let processes = state.chat.clone();
	super::off_main(move || {
		processes.stop(&request_id);
		Ok(())
	})
	.await
}

#[cfg(test)]
mod tests {
	use super::*;
	#[test]
	fn workspace_limits_cover_aliases_and_release_on_exit() {
		let a = tempfile::tempdir().expect("first workspace");
		let b = tempfile::tempdir().expect("second workspace");
		let cwd = a.path().to_str().expect("UTF-8 workspace path");
		let pool = Processes::default();
		let reserve = || pool.reserve(uuid::Uuid::new_v4().to_string()).expect("reserve turn");
		let mut first = reserve();
		first.mode = Mode::Auto;
		first.claim_workspace(cwd, "p").expect("first edit");
		let mut another = reserve();
		another.mode = Mode::Full;
		assert!(another.claim_workspace(cwd, "p").is_err());
		another.mode = Mode::Auto;
		assert!(another
			.claim_workspace(a.path().join(".").to_str().expect("UTF-8 alias"), "other")
			.is_err());
		another
			.claim_workspace(b.path().to_str().expect("second path"), "another")
			.expect("independent edit");
		let readers: Vec<_> = (0..7)
			.map(|_| {
				let request = reserve();
				request.claim_workspace(cwd, "p").expect("parallel reader");
				request
			})
			.collect();
		assert!(reserve().claim_workspace(cwd, "other").is_err());
		assert!(reserve().claim_workspace(b.path().to_str().expect("second path"), "p").is_err());
		drop(first);
		let mut next = reserve();
		next.mode = Mode::Auto;
		next.claim_workspace(cwd, "p").expect("lock released");
		drop(readers);
	}
	#[test]
	fn registered_project_accepts_only_live_worktree_roots() {
		let dir = tempfile::tempdir().expect("checkout fixture");
		let project = dir.path().join("repo");
		let alternate = dir.path().join("linked");
		let repo = git2::Repository::init(&project).expect("init repository");
		let user = git2::Signature::now("Test", "test@example.org").expect("commit author");
		let tree = repo
			.find_tree(repo.index().expect("repository index").write_tree().expect("write tree"))
			.expect("read tree");
		repo.commit(Some("HEAD"), &user, &user, "test", &tree, &[]).expect("initial commit");
		repo.worktree("linked", &alternate, None).expect("linked checkout");
		let select = |folder: &Path| {
			workspace(project.to_str().expect("project path").into(), folder.to_str())
		};
		assert!(select(&project).is_ok());
		assert!(select(&alternate).is_ok());
		assert!(select(&project.join(".git")).is_err());
		assert!(select(dir.path()).is_err());
	}
	#[test]
	fn temporary_paths_must_be_local_absolute_directories() {
		let root = tempfile::tempdir().expect("temporary folder");
		assert!(local_folder(root.path().to_str().expect("temporary path")).is_ok());
		assert!(local_folder("relative/path").is_err());
		assert!(local_folder("//server/share").is_err());
	}
	#[test]
	#[ignore = "reads the installed Codex account type and catalog without starting a turn"]
	fn installed_codex_catalog() {
		let tmp = tempfile::tempdir().expect("test profile");
		let db = Db::open(&tmp.path().join("data")).expect("test database");
		let folder = tmp.path().join("project");
		std::fs::create_dir(&folder).expect("project directory");
		let project =
			crate::commands::projects::add_project_in(&db, folder.to_str().expect("project path"))
				.expect("register project");
		let codex = agents::descriptor(agents::CODEX).expect("Codex descriptor");
		profiles::ensure_default_for(&db, codex.id, &agents::ambient_dir(codex))
			.expect("Codex profile");
		let pool = Processes::default();
		let ticket = pool.reserve(uuid::Uuid::new_v4().to_string()).expect("reserve discovery");
		let (models, answer) = run(
			db,
			project.id,
			ticket,
			Selection { provider: Provider::Codex, model: String::new(), effort: String::new() },
			None,
			None,
		)
		.expect("discover installed models");
		assert!(!models.is_empty() && answer.text.is_empty() && answer.images.is_empty());
		assert!(pool.0.lock().is_empty());
	}

	#[test]
	fn cancellation_releases_reservation() {
		let pool = Processes::default();
		let id = uuid::Uuid::new_v4().to_string();
		let request = pool.reserve(id.clone()).expect("reserve chat");
		assert!(pool.reserve(id.clone()).is_err());
		pool.stop(&id);
		assert!(pool.reserve(id.clone()).is_err());
		drop(request);
		assert!(pool.0.lock().is_empty());
	}
}
