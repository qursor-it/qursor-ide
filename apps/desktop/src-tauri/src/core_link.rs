//! The app's link to its qursor-core: find the one serving this data folder or
//! start it, then stay connected as the `app` client
//! (docs/superpowers/specs/2026-11-26-local-core-design.md §1-§3).
//!
//! The renderer talks to the core itself; this link is for what only the app
//! can do — the quit guard's counts, the shutdown on quit, window focus for the
//! attention notifier, and the live session ids the indexer must not reap.

use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{bail, Context};
use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use qursor_core::protocol::PROTOCOL_VERSION;
use qursor_core::server::record::{self, Record};
use qursor_core::services::ide::lockfile::pid_is_alive;
use qursor_core::services::usage::mcp::GO_KEY_ENV;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::io::AsyncBufReadExt;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot, watch};
use tokio_tungstenite::tungstenite::Message;
use tracing::{info, warn};
use zeroize::Zeroizing;

use crate::error::{AppError, AppResult};

/// A recorded core gets this long to answer before another is started.
const HANDSHAKE: Duration = Duration::from_secs(3);
/// From spawn to the `ready` line (design §1).
const READY: Duration = Duration::from_secs(10);
/// `core.shutdown` until the socket closes.
const SHUTDOWN: Duration = Duration::from_secs(3);
/// `core.suspendAll` until its answer: the core waits up to 5 s for the Claude
/// sessions to exit before it answers. The close after it has [`SHUTDOWN`].
const SUSPEND_ALL: Duration = Duration::from_secs(10);
/// How long a core on its way out (an app relaunching into itself) may keep
/// the data folder's lock before `ensure` gives up.
const HOLDER: Duration = Duration::from_secs(10);
/// Between two looks at a holder that is going away.
const HOLDER_POLL: Duration = Duration::from_millis(250);
/// The core closes a client silent for two of these (§3).
const PING: Duration = Duration::from_secs(10);
/// Between two tries at linking again, doubling, as the renderer's client.
const RELINK_MIN: Duration = Duration::from_millis(100);
const RELINK_MAX: Duration = Duration::from_secs(2);

type Ws = tokio_tungstenite::WebSocketStream<TcpStream>;

/// Where the renderer finds the core. Mirrored as `CoreEndpoint` in
/// `@factorai/types`; the secret never goes to storage or a log (§3).
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoreEndpoint {
	pub url: String,
	pub secret: String,
	pub host_id: String,
}

/// What `core.suspendAll` answered: sessions saved for `--resume`, and sessions
/// that had not exited in time and were stopped with the core.
#[derive(Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SuspendedAll {
	pub suspended: usize,
	pub not_suspended: usize,
}

/// An `rpc_error`'s payload. `AppError` only serializes, so the app reads the
/// two fields it needs.
#[derive(Debug, Deserialize)]
struct WireError {
	kind: String,
	message: Option<String>,
}

impl std::fmt::Display for WireError {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		match &self.message {
			Some(message) => write!(f, "{}: {message}", self.kind),
			None => f.write_str(&self.kind),
		}
	}
}

impl std::error::Error for WireError {}

type Reply = Result<Value, anyhow::Error>;

#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
	live: usize,
	working: usize,
	/// Agent terminals, one per session: `session_ids` holds both ids of an
	/// adopted one.
	agents: usize,
	session_ids: HashSet<String>,
}

struct Inner {
	endpoint: CoreEndpoint,
	pid: u32,
	/// The core is in a job, so it may die with the app's (issue #17): see
	/// [`core_in_a_job`]. Read from the process on every link, a found one too.
	shares_app_job: bool,
	out: mpsc::UnboundedSender<Message>,
	pending: Mutex<HashMap<u64, oneshot::Sender<Reply>>>,
	next_id: AtomicU64,
	/// The last `core.counts`, and the request that produced it: answers can
	/// arrive out of order, and an older one must not overwrite a newer one.
	counts: Mutex<(u64, Counts)>,
	closed: watch::Receiver<bool>,
}

#[derive(Clone)]
pub struct CoreLink(Arc<Inner>);

impl CoreLink {
	/// Use the core `core.json` names if it is alive and answers with our
	/// secret and protocol; otherwise start one.
	pub async fn ensure(data_dir: &Path, app_version: &str, binary: &Path) -> anyhow::Result<Self> {
		Self::ensure_with(data_dir, app_version, binary, &[]).await
	}

	/// `ensure`, giving a core it starts `env` on top of ours.
	///
	/// A recorded core that is alive but does not answer may be one on its way
	/// out (the app that owned it relaunched), and it keeps the lock until it
	/// has killed its terminals. The core started meanwhile exits 3, and this
	/// tries again until the holder is gone, for up to [`HOLDER`].
	pub async fn ensure_with(
		data_dir: &Path,
		app_version: &str,
		binary: &Path,
		env: &[(&str, &str)],
	) -> anyhow::Result<Self> {
		let dir = record::core_dir(data_dir)?;
		let deadline = Instant::now() + HOLDER;
		loop {
			if let Some(rec) = read_record(&dir) {
				if !pid_is_alive(rec.pid) {
					record::remove(&dir);
				} else if rec.protocol_version == PROTOCOL_VERSION {
					match handshake(rec.port, &rec.secret, app_version).await {
						Ok((ws, host_id)) => return Ok(Self::run(ws, rec, host_id)),
						Err(error) => warn!("the recorded core did not answer: {error:#}"),
					}
				}
			}
			match spawn(binary, data_dir, env).await? {
				Started::Ready { mut child, pid, port } => {
					let rec = match read_record(&dir) {
						Some(rec) if rec.pid == pid && rec.port == port => rec,
						_ => {
							let _ = child.start_kill();
							bail!("qursor-core's record does not name the process just started");
						}
					};
					return match handshake(port, &rec.secret, app_version).await {
						Ok((ws, host_id)) => {
							info!(pid, port, "qursor-core started");
							Ok(Self::run(ws, rec, host_id))
						}
						Err(error) => {
							let _ = child.start_kill();
							Err(error)
						}
					};
				}
				Started::LockHeld if Instant::now() < deadline => {
					tokio::time::sleep(HOLDER_POLL).await;
				}
				Started::LockHeld => bail!("{}", exit_reason(Some(3))),
			}
		}
	}

	pub fn endpoint(&self) -> CoreEndpoint {
		self.0.endpoint.clone()
	}

	pub fn pid(&self) -> u32 {
		self.0.pid
	}

	/// Whether the core may die with the app's job (see `Inner::shares_app_job`).
	pub fn shares_app_job(&self) -> bool {
		self.0.shares_app_job
	}

	/// One RPC; an `rpc_error` comes back as the error.
	pub async fn request(&self, method: &str, params: Value) -> anyhow::Result<Value> {
		request(&self.0, method, params).await
	}

	/// Whether the core has closed the connection: it stopped or died.
	pub fn is_closed(&self) -> bool {
		*self.0.closed.borrow()
	}

	/// Returns once the connection has closed.
	pub async fn closed(&self) {
		let mut closed = self.0.closed.clone();
		let _ = closed.wait_for(|closed| *closed).await;
	}

	/// Ask the core for its counts now, for a decision that cannot use the
	/// last ones (the quit guard, deleting a session's transcript).
	pub async fn refresh(&self) -> anyhow::Result<()> {
		refresh(&self.0).await
	}

	/// `(live, working)`: every terminal, and the agents working now.
	pub fn counts(&self) -> (usize, usize, usize) {
		let counts = self.0.counts.lock();
		(counts.1.live, counts.1.working, counts.1.agents)
	}

	/// Both ids of every live agent session (ADR-0062).
	pub fn live_session_ids(&self) -> HashSet<String> {
		self.0.counts.lock().1.session_ids.clone()
	}

	/// Kill every terminal and stop the core (`keepTerminals: false`, today's
	/// kill-on-quit), and wait for it to close the connection.
	pub async fn shutdown(&self) -> anyhow::Result<()> {
		let mut closed = self.0.closed.clone();
		tokio::time::timeout(SHUTDOWN, async {
			let asked = self.request("core.shutdown", json!({ "keepTerminals": false })).await;
			// A connection that closed under the request is the outcome wanted.
			if let Err(error) = asked {
				if !*closed.borrow() {
					return Err(error);
				}
			}
			let _ = closed.wait_for(|closed| *closed).await;
			Ok(())
		})
		.await
		.context("qursor-core did not stop within 3 s")?
	}

	/// Suspend every Claude session and stop the core with the rest, and wait
	/// for it to close the connection. Unlike [`CoreLink::shutdown`], a
	/// connection that closes before the answer is an error: the sessions may
	/// not have been saved.
	pub async fn suspend_all(&self) -> anyhow::Result<SuspendedAll> {
		let answer = tokio::time::timeout(SUSPEND_ALL, self.request("core.suspendAll", json!({})))
			.await
			.context("qursor-core did not suspend its sessions within 10 s")??;
		// HOLDER, the tolerance the next app's `ensure` gives an exiting core:
		// the shells and SSH tabs still have to die after the answer.
		tokio::time::timeout(HOLDER, self.closed())
			.await
			.context("qursor-core did not stop within 10 s of suspending its sessions")?;
		Ok(serde_json::from_value(answer)?)
	}

	fn run(ws: Ws, rec: Record, host_id: String) -> Self {
		let (mut sink, mut stream) = ws.split();
		let (out, mut outgoing) = mpsc::unbounded_channel::<Message>();
		let (closed_tx, closed) = watch::channel(false);
		let inner = Arc::new(Inner {
			endpoint: CoreEndpoint {
				url: format!("ws://127.0.0.1:{}/", rec.port),
				secret: rec.secret,
				host_id,
			},
			pid: rec.pid,
			shares_app_job: shares_app_job(rec.pid, core_in_a_job(rec.pid)),
			out,
			pending: Mutex::default(),
			next_id: AtomicU64::new(1),
			counts: Mutex::default(),
			closed,
		});
		tokio::spawn(async move {
			while let Some(msg) = outgoing.recv().await {
				if sink.send(msg).await.is_err() {
					break;
				}
			}
		});
		let pinger = inner.clone();
		tokio::spawn(async move {
			let mut closed = pinger.closed.clone();
			loop {
				tokio::select! {
					_ = closed.wait_for(|closed| *closed) => return,
					_ = tokio::time::sleep(PING) => {
						let ping = Message::Text(json!({ "type": "ping" }).to_string().into());
						if pinger.out.send(ping).is_err() {
							return;
						}
					}
				}
			}
		});
		let reader = inner.clone();
		tokio::spawn(async move {
			while let Some(Ok(msg)) = stream.next().await {
				if let Message::Text(text) = msg {
					on_text(&reader, &text);
				}
			}
			let _ = closed_tx.send(true);
			for (_, call) in reader.pending.lock().drain() {
				let _ = call.send(Err(anyhow::anyhow!("the connection to qursor-core closed")));
			}
			warn!("the connection to qursor-core closed");
		});
		// A core we found may already have terminals.
		refresh_counts(&inner);
		Self(inner)
	}
}

async fn request(inner: &Inner, method: &str, params: Value) -> anyhow::Result<Value> {
	let id = inner.next_id.fetch_add(1, Ordering::Relaxed);
	let (tx, rx) = oneshot::channel();
	inner.pending.lock().insert(id, tx);
	let msg = json!({ "type": "request", "requestId": id, "method": method, "params": params });
	if inner.out.send(Message::Text(msg.to_string().into())).is_err() {
		inner.pending.lock().remove(&id);
		bail!("the connection to qursor-core is closed");
	}
	rx.await.context("the connection to qursor-core closed")?
}

fn on_text(inner: &Arc<Inner>, text: &str) {
	let Ok(msg) = serde_json::from_str::<Value>(text) else {
		return warn!("qursor-core sent a frame that is not JSON");
	};
	match msg["type"].as_str() {
		Some("response" | "rpc_error") => {
			let Some(id) = msg["requestId"].as_u64() else { return };
			let Some(call) = inner.pending.lock().remove(&id) else { return };
			let reply = if msg["type"] == "response" {
				Ok(msg["result"].clone())
			} else {
				Err(match serde_json::from_value::<WireError>(msg["error"].clone()) {
					Ok(error) => error.into(),
					Err(error) => error.into(),
				})
			};
			let _ = call.send(reply);
		}
		// What changes the counts or a session's ids.
		Some("event")
			if matches!(
				msg["event"].as_str(),
				Some("terminalStatus" | "terminalExit" | "sessionAdopted")
			) =>
		{
			refresh_counts(inner)
		}
		_ => {}
	}
}

fn refresh_counts(inner: &Arc<Inner>) {
	let inner = inner.clone();
	tokio::spawn(async move {
		if let Err(error) = refresh(&inner).await {
			warn!("could not read qursor-core's counts: {error:#}");
		}
	});
}

async fn refresh(inner: &Inner) -> anyhow::Result<()> {
	let seq = inner.next_id.load(Ordering::Relaxed);
	let counts: Counts = serde_json::from_value(request(inner, "core.counts", Value::Null).await?)?;
	let mut held = inner.counts.lock();
	if seq >= held.0 {
		*held = (seq, counts);
	}
	Ok(())
}

fn read_record(dir: &Path) -> Option<Record> {
	let bytes = std::fs::read(dir.join("core.json")).ok()?;
	match serde_json::from_slice(&bytes) {
		Ok(rec) => Some(rec),
		Err(error) => {
			warn!(%error, "core.json does not parse");
			None
		}
	}
}

/// Connect, `hello`, and wait for a `server_info` speaking our protocol.
async fn handshake(port: u16, secret: &str, app_version: &str) -> anyhow::Result<(Ws, String)> {
	tokio::time::timeout(HANDSHAKE, async {
		let stream = TcpStream::connect(("127.0.0.1", port)).await?;
		let url = format!("ws://127.0.0.1:{port}/");
		let (mut ws, _) = tokio_tungstenite::client_async(url.as_str(), stream).await?;
		let hello = json!({
			"type": "hello",
			"secret": secret,
			"clientId": format!("app-{}", std::process::id()),
			"clientType": "app",
			"protocolVersion": PROTOCOL_VERSION,
			"appVersion": app_version,
			"capabilities": [],
		});
		ws.send(Message::Text(hello.to_string().into())).await?;
		let text = match ws.next().await {
			Some(Ok(Message::Text(text))) => text,
			// A core of another protocol says so in its close (ADR-0131).
			Some(Ok(Message::Close(Some(frame)))) if !frame.reason.is_empty() => {
				bail!("the core refused the connection: {}", frame.reason)
			}
			_ => bail!("closed before server_info (wrong secret?)"),
		};
		let info: Value = serde_json::from_str(&text)?;
		if info["type"] != "server_info" {
			bail!("the first frame was not server_info");
		}
		if info["protocolVersion"] != PROTOCOL_VERSION {
			bail!("speaks protocol {}, not {PROTOCOL_VERSION}", info["protocolVersion"]);
		}
		let host_id = info["hostId"].as_str().context("server_info without hostId")?.to_string();
		Ok((ws, host_id))
	})
	.await
	.context("no server_info within 3 s")?
}

enum Started {
	Ready {
		child: Box<tokio::process::Child>,
		pid: u32,
		port: u16,
	},
	/// Exit 3: another core holds the data folder's lock.
	LockHeld,
}

/// The core's arguments. On Windows the core outlives the app and decides for
/// itself when to exit, so it is not told our pid; elsewhere it watches it.
fn spawn_args(data_dir: &Path, parent_pid: u32, windows: bool) -> Vec<OsString> {
	let mut args = vec![OsString::from("--data-dir"), data_dir.into()];
	if !windows {
		args.push("--parent-pid".into());
		args.push(parent_pid.to_string().into());
	}
	args
}

/// Start the core detached (not the app's child, so a crash of the app does
/// not take it along, §1) and read its port off the `ready` line.
async fn spawn(binary: &Path, data_dir: &Path, env: &[(&str, &str)]) -> anyhow::Result<Started> {
	let mut cmd = tokio::process::Command::new(binary);
	cmd.args(spawn_args(data_dir, std::process::id(), cfg!(windows)))
		.envs(env.iter().copied())
		.stdin(Stdio::null())
		.stdout(Stdio::piped())
		// The core logs to `core/core.log`; nobody reads a detached stderr.
		.stderr(Stdio::null());
	let mut child = detached_spawn(&mut cmd)
		.with_context(|| format!("could not start {}", binary.display()))?;
	let pid = child.id().context("qursor-core exited at once")?;
	let stdout = child.stdout.take().context("qursor-core's stdout")?;
	let mut lines = tokio::io::BufReader::new(stdout).lines();
	let line = match tokio::time::timeout(READY, lines.next_line()).await {
		Ok(Ok(line)) => line,
		Ok(Err(error)) => {
			let _ = child.start_kill();
			return Err(error.into());
		}
		Err(_) => {
			let _ = child.start_kill();
			bail!("qursor-core did not report ready within 10 s");
		}
	};
	let Some(line) = line else {
		let status = child.wait().await?;
		if status.code() == Some(3) {
			return Ok(Started::LockHeld);
		}
		bail!("qursor-core exited before it was ready: {}", exit_reason(status.code()));
	};
	#[derive(Deserialize)]
	struct Ready {
		ready: bool,
		port: u16,
	}
	match serde_json::from_str::<Ready>(&line) {
		Ok(Ready { ready: true, port }) => Ok(Started::Ready { child: Box::new(child), pid, port }),
		Ok(_) => {
			let _ = child.start_kill();
			bail!("qursor-core said it is not ready")
		}
		Err(error) => {
			let _ = child.start_kill();
			Err(error).with_context(|| format!("qursor-core's ready line is not JSON: {line:?}"))
		}
	}
}

/// The binary's exit codes (its header in `qursor-core.rs`).
fn exit_reason(code: Option<i32>) -> String {
	match code {
		Some(2) => "it did not understand its arguments".into(),
		Some(3) => "another qursor-core holds this data folder and did not answer".into(),
		Some(4) => "the database is missing or not migrated".into(),
		Some(code) => format!("exit code {code}; see core/core.log"),
		None => "killed by a signal".into(),
	}
}

#[cfg(windows)]
fn detached_spawn(cmd: &mut tokio::process::Command) -> std::io::Result<tokio::process::Child> {
	use windows_sys::Win32::System::Threading::{
		CREATE_BREAKAWAY_FROM_JOB, CREATE_NEW_PROCESS_GROUP, CREATE_NO_WINDOW, DETACHED_PROCESS,
	};
	let flags = DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP | CREATE_NO_WINDOW;
	cmd.creation_flags(flags | CREATE_BREAKAWAY_FROM_JOB);
	match cmd.spawn() {
		// A job that does not allow breakaway (a terminal or an IDE that runs
		// us in one) refuses the flag; the core then shares our job, and if
		// that job kills on close it dies with the app; the link sees it in a
		// job and the quit dialog does not offer "Leave them running".
		Err(e) if e.raw_os_error() == Some(5) => {
			warn!(
				"the core could not break away from the app's job; if that job kills its \
				 processes on close, every session ends when the app does"
			);
			cmd.creation_flags(flags);
			cmd.spawn()
		}
		other => other,
	}
}

#[cfg(unix)]
fn detached_spawn(cmd: &mut tokio::process::Command) -> std::io::Result<tokio::process::Child> {
	cmd.process_group(0);
	cmd.spawn()
}

/// Whether the core is in any job. Started with `CREATE_BREAKAWAY_FROM_JOB` it
/// is in none unless the app's job refused the flag, so "any job" is the
/// signal; a job that does not kill on close only hides "Leave them running".
#[cfg(windows)]
fn core_in_a_job(pid: u32) -> std::io::Result<bool> {
	use windows_sys::Win32::Foundation::CloseHandle;
	use windows_sys::Win32::System::JobObjects::IsProcessInJob;
	use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};

	let process = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
	if process.is_null() {
		return Err(std::io::Error::last_os_error());
	}
	let mut in_job = 0;
	let asked = unsafe { IsProcessInJob(process, std::ptr::null_mut(), &mut in_job) } != 0;
	let error = std::io::Error::last_os_error();
	unsafe {
		CloseHandle(process);
	}
	if !asked {
		return Err(error);
	}
	Ok(in_job != 0)
}

/// Off Windows the core watches the app's pid and stops with it anyway.
#[cfg(unix)]
fn core_in_a_job(_: u32) -> std::io::Result<bool> {
	Ok(false)
}

/// A core whose job cannot be read counts as sharing ours: offering "Leave them
/// running" for one that then dies is what the "forgotten agents" rule forbids.
fn shares_app_job(pid: u32, in_job: std::io::Result<bool>) -> bool {
	in_job.unwrap_or_else(|error| {
		warn!(
			pid,
			"could not tell whether qursor-core is in a job; not offering to keep it: {error}"
		);
		true
	})
}

/// The core binary Tauri bundles beside the app (`bundle.externalBin`), and
/// cargo builds beside it in development.
pub fn sidecar() -> anyhow::Result<PathBuf> {
	let exe = std::env::current_exe()?;
	let dir = exe.parent().context("the app's executable has no folder")?;
	Ok(dir.join(format!("qursor-core{}", std::env::consts::EXE_SUFFIX)))
}

/// The other Qursor IDE's core, if it is running: the dev build and the
/// installed app keep sibling data folders, named by their identifiers, and
/// each runs a core over the same `~/.claude`, so both can resume one session
/// (issue #11). One sentence for the renderer, or `None`.
pub fn sibling_core_notice(data_dir: &Path, identifier: &str) -> Option<String> {
	let (sibling, name) = match identifier {
		"it.qursor.ide" => ("it.qursor.ide-dev", "dev build"),
		"it.qursor.ide-dev" => ("it.qursor.ide", "installed"),
		_ => return None,
	};
	let rec = read_record(&data_dir.parent()?.join(sibling).join("core"))?;
	pid_is_alive(rec.pid).then(|| {
		format!(
			"Another Qursor IDE ({name}) is running. Opening the same session in both can \
			 resume it twice."
		)
	})
}

/// Why [`CoreCell`] starts no core, if it does not.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stop {
	Running,
	/// `suspend_all` began; a failed update moves it back to `Running`.
	Updating,
	/// The app is quitting: nothing undoes it.
	Quit,
}

impl Stop {
	/// Why no core is linked, for the one asking.
	fn error(self) -> AppError {
		match self {
			Stop::Updating => AppError::Process("qursor-core is stopping for an update".into()),
			Stop::Running | Stop::Quit => {
				AppError::Process("qursor-core was stopped for the quit".into())
			}
		}
	}
}

/// The link once it exists. Setup starts it off the main thread with
/// [`CoreCell::keep_linked`], which links again whenever it closes, and whoever
/// asks waits for it. A failure is not kept: the next ask tries again, and so
/// does an ask after the core has gone away, until the app stops it on quit.
pub struct CoreCell {
	/// The last link, closed or not: its counts are the last ones heard.
	link: Mutex<Option<CoreLink>>,
	/// One `ensure` at a time.
	starting: tokio::sync::Mutex<()>,
	/// Set under `link`'s lock, so a link stored after a stop is impossible. A
	/// watch, so `keep_linked` relinks once a failed update is `Running` again.
	stop: watch::Sender<Stop>,
	data_dir: PathBuf,
	app_version: String,
	binary: PathBuf,
	/// The OpenCode Go key the app took out of its environment, for the core
	/// to read (design §5a: the core owns the key).
	go_key: Option<Zeroizing<String>>,
}

impl CoreCell {
	pub fn new(
		data_dir: PathBuf,
		app_version: String,
		binary: PathBuf,
		go_key: Option<Zeroizing<String>>,
	) -> Self {
		Self {
			link: Mutex::new(None),
			starting: tokio::sync::Mutex::new(()),
			stop: watch::Sender::new(Stop::Running),
			data_dir,
			app_version,
			binary,
			go_key,
		}
	}

	/// Link, and link again each time the link closes (a sleep, a reset, a core
	/// that died), while the cell is not stopped: the quit guard, the indexer and
	/// routines read what this keeps up. `on_link` runs on every new link. Never
	/// returns: an update that fails is `Running` again, and this links again.
	pub async fn keep_linked(&self, on_link: impl Fn(&CoreLink)) {
		let mut backoff = RELINK_MIN;
		let mut stop = self.stop.subscribe();
		loop {
			// The sender is `self`'s: it outlives this borrow, so this only waits.
			let _ = stop.wait_for(|stop| *stop == Stop::Running).await;
			match self.link().await {
				Ok(link) => {
					backoff = RELINK_MIN;
					on_link(&link);
					link.closed().await;
				}
				// `link` has logged why.
				Err(_) => {
					tokio::time::sleep(backoff).await;
					backoff = (backoff * 2).min(RELINK_MAX);
				}
			}
		}
	}

	pub async fn link(&self) -> AppResult<CoreLink> {
		if let Some(link) = self.ready() {
			return Ok(link);
		}
		let _one = self.starting.lock().await;
		if let Some(link) = self.ready() {
			return Ok(link);
		}
		let stop = *self.stop.borrow();
		if stop != Stop::Running {
			return Err(stop.error());
		}
		let env: Vec<(&str, &str)> =
			self.go_key.iter().map(|key| (GO_KEY_ENV, key.as_str())).collect();
		match CoreLink::ensure_with(&self.data_dir, &self.app_version, &self.binary, &env).await {
			Ok(link) => {
				let stop = {
					let mut slot = self.link.lock();
					let stop = *self.stop.borrow();
					if stop == Stop::Running {
						*slot = Some(link.clone());
						return Ok(link);
					}
					stop
				};
				// `shutdown` ran while this was starting and found no link to stop.
				// An update's suspend is stopping the core itself, sessions saved:
				// this link is left to close with it.
				if stop == Stop::Quit {
					if let Err(error) = link.shutdown().await {
						warn!("qursor-core did not stop cleanly: {error:#}");
					}
				}
				Err(stop.error())
			}
			Err(error) => {
				warn!("qursor-core is not available: {error:#}");
				Err(AppError::Process(format!("qursor-core is not available: {error:#}")))
			}
		}
	}

	/// The link if it is up, without waiting.
	pub fn ready(&self) -> Option<CoreLink> {
		self.link.lock().as_ref().filter(|link| !link.is_closed()).cloned()
	}

	/// Stop the core with every terminal it holds (kill-on-quit), and start no
	/// other: the app is going away.
	pub async fn shutdown(&self) {
		let link = {
			let slot = self.link.lock();
			self.stop.send_replace(Stop::Quit);
			slot.as_ref().filter(|link| !link.is_closed()).cloned()
		};
		if let Some(link) = link {
			if let Err(error) = link.shutdown().await {
				warn!("qursor-core did not stop cleanly: {error:#}");
			}
		}
	}

	/// Suspend every Claude session and stop the core with the rest, for the
	/// updater's relaunch, and start no other, as [`CoreCell::shutdown`]. The
	/// core is linked first, a running one or a new one: a link that is down
	/// does not mean no core holds sessions. A failure hands the core back to
	/// `keep_linked`, so the app keeps working and a retry asks the real core.
	pub async fn suspend_all(&self) -> AppResult<SuspendedAll> {
		let link = loop {
			let link = self.link().await?;
			let slot = self.link.lock();
			// A quit since the link wins: it is not turned into an update.
			let stop = *self.stop.borrow();
			if stop != Stop::Running {
				return Err(stop.error());
			}
			// Stopped only while the slot still holds this link, open: one that
			// closed meanwhile is linked and asked again, rather than stopping the
			// cell while a new link may be starting.
			if slot.as_ref().is_some_and(|held| Arc::ptr_eq(&held.0, &link.0) && !held.is_closed())
			{
				self.stop.send_replace(Stop::Updating);
				break link;
			}
		};
		link.suspend_all().await.map_err(|error| {
			self.resume_after_failed_update();
			AppError::Process(format!("{error:#}"))
		})
	}

	/// Undo [`CoreCell::suspend_all`]'s stop when the update goes no further:
	/// `keep_linked` starts a core again, which finds the suspended sessions in
	/// `suspended.json`, and a retry has a core to ask. A quit made meanwhile
	/// stays: the app is going away.
	pub fn resume_after_failed_update(&self) {
		self.stop.send_if_modified(|stop| {
			let updating = *stop == Stop::Updating;
			if updating {
				*stop = Stop::Running;
			}
			updating
		});
	}

	/// `(live, working, agents)` as last heard, from a link that may have closed since
	/// and is coming back. No link ever means no core was reached, and so no
	/// terminal was started.
	pub fn last_counts(&self) -> (usize, usize, usize) {
		self.link.lock().as_ref().map(CoreLink::counts).unwrap_or((0, 0, 0))
	}

	/// Whether the last core linked may die with the app's job, like
	/// [`CoreCell::last_counts`]. No link ever: no core to keep.
	pub fn core_shares_app_job(&self) -> bool {
		self.link.lock().as_ref().is_some_and(CoreLink::shares_app_job)
	}

	/// As last heard, like [`CoreCell::last_counts`]: a link coming back must
	/// not make the indexer reap a session that is still running.
	pub fn live_session_ids(&self) -> HashSet<String> {
		self.link.lock().as_ref().map(CoreLink::live_session_ids).unwrap_or_default()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn windows_core_is_not_given_the_app_pid() {
		let args = spawn_args(Path::new("data"), 42, true);
		assert_eq!(args, ["--data-dir", "data"].map(OsString::from));
	}

	#[test]
	fn unix_core_watches_the_app_pid() {
		let args = spawn_args(Path::new("data"), 42, false);
		assert_eq!(args, ["--data-dir", "data", "--parent-pid", "42"].map(OsString::from));
	}

	#[test]
	fn a_core_in_a_job_or_unreadable_shares_the_app_job() {
		assert!(shares_app_job(42, Ok(true)));
		assert!(!shares_app_job(42, Ok(false)));
		assert!(shares_app_job(42, Err(std::io::Error::from_raw_os_error(5))));
	}

	#[test]
	fn a_live_process_can_be_asked_about_its_job() {
		assert!(core_in_a_job(std::process::id()).is_ok());
	}

	/// `<base>/<sibling>/core/core.json` naming `pid`.
	fn sibling_record(base: &Path, sibling: &str, pid: u32) {
		let rec = Record {
			pid,
			protocol_version: PROTOCOL_VERSION,
			app_version: "0.0.0".into(),
			port: 1,
			secret: "secret".into(),
		};
		record::write(&record::core_dir(&base.join(sibling)).unwrap(), &rec).unwrap();
	}

	#[test]
	fn the_other_instance_s_live_core_is_noticed() {
		let base = tempfile::tempdir().unwrap();
		let installed = base.path().join("it.qursor.ide");
		let dev = base.path().join("it.qursor.ide-dev");
		assert_eq!(sibling_core_notice(&installed, "it.qursor.ide"), None, "no record");

		sibling_record(base.path(), "it.qursor.ide-dev", std::process::id());
		let notice = sibling_core_notice(&installed, "it.qursor.ide").unwrap();
		assert_eq!(
			notice,
			"Another Qursor IDE (dev build) is running. Opening the same session in both can \
			 resume it twice."
		);
		// Only the two that share `~/.claude` are siblings.
		assert_eq!(sibling_core_notice(&installed, "it.qursor.ide-windows-smoke"), None);

		sibling_record(base.path(), "it.qursor.ide", std::process::id());
		assert!(sibling_core_notice(&dev, "it.qursor.ide-dev").unwrap().contains("(installed)"));
	}

	#[test]
	fn a_sibling_record_whose_core_is_gone_says_nothing() {
		let base = tempfile::tempdir().unwrap();
		let mut child = std::process::Command::new(std::env::current_exe().unwrap())
			.arg("--list")
			.stdout(Stdio::null())
			.spawn()
			.unwrap();
		let dead = child.id();
		child.wait().unwrap();
		sibling_record(base.path(), "it.qursor.ide-dev", dead);
		assert_eq!(sibling_core_notice(&base.path().join("it.qursor.ide"), "it.qursor.ide"), None);
	}

	/// What the fake core does with `core.suspendAll`.
	#[derive(Clone, Copy, PartialEq)]
	enum Suspend {
		Answer,
		Refuse,
		/// No answer: only `core.shutdown` closes the connection.
		Hang,
	}

	/// A core in `data_dir` that answers the handshake and `core.counts`, and
	/// `core.suspendAll` as `suspend` says, closing the connection after its
	/// answer, and after `core.shutdown`.
	async fn fake_core(data_dir: &Path, suspend: Suspend) {
		let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
		let rec = Record {
			pid: std::process::id(),
			protocol_version: PROTOCOL_VERSION,
			app_version: "0.0.0".into(),
			port: listener.local_addr().unwrap().port(),
			secret: "secret".into(),
		};
		record::write(&record::core_dir(data_dir).unwrap(), &rec).unwrap();
		tokio::spawn(async move {
			loop {
				let (stream, _) = listener.accept().await.unwrap();
				tokio::spawn(async move {
					let mut ws = tokio_tungstenite::accept_async(stream).await.unwrap();
					ws.next().await; // hello
					let info = json!({ "type": "server_info", "protocolVersion": PROTOCOL_VERSION, "hostId": "h" });
					ws.send(Message::Text(info.to_string().into())).await.unwrap();
					while let Some(Ok(Message::Text(text))) = ws.next().await {
						let msg: Value = serde_json::from_str(&text).unwrap();
						if msg["type"] != "request" {
							continue;
						}
						let id = &msg["requestId"];
						if msg["method"] == "core.shutdown" {
							return;
						}
						if msg["method"] == "core.suspendAll" && suspend != Suspend::Hang {
							let answer = if suspend == Suspend::Refuse {
								json!({ "type": "rpc_error", "requestId": id, "error": { "kind": "Process", "message": "refused" } })
							} else {
								json!({ "type": "response", "requestId": id, "result": { "suspended": 1, "notSuspended": 0 } })
							};
							let _ = ws.send(Message::Text(answer.to_string().into())).await;
							return;
						}
						if msg["method"] == "core.suspendAll" {
							continue;
						}
						let counts = json!({ "type": "response", "requestId": id, "result": { "live": 0, "working": 0, "agents": 0, "sessionIds": [] } });
						let _ = ws.send(Message::Text(counts.to_string().into())).await;
					}
				});
			}
		});
	}

	#[tokio::test]
	async fn suspending_with_no_core_reachable_is_an_error() {
		let dir = tempfile::tempdir().unwrap();
		let cell = CoreCell::new(dir.path().into(), "0.0.0".into(), "missing-core".into(), None);
		assert!(cell.suspend_all().await.is_err());
	}

	#[tokio::test]
	async fn a_failed_suspend_hands_the_core_back() {
		let dir = tempfile::tempdir().unwrap();
		fake_core(dir.path(), Suspend::Refuse).await;
		let cell =
			Arc::new(CoreCell::new(dir.path().into(), "0.0.0".into(), "missing-core".into(), None));
		let (linked, mut links) = mpsc::unbounded_channel();
		let keeper = cell.clone();
		tokio::spawn(async move { keeper.keep_linked(|_| linked.send(()).unwrap()).await });
		links.recv().await.unwrap();

		let error = cell.suspend_all().await.unwrap_err();
		assert!(error.to_string().contains("refused"), "{error}");
		// The refusal closed the link: `keep_linked` links again, and so does an ask.
		tokio::time::timeout(Duration::from_secs(5), links.recv()).await.unwrap().unwrap();
		assert!(cell.link().await.is_ok());
	}

	#[tokio::test]
	async fn a_failed_update_after_the_suspend_links_again() {
		let dir = tempfile::tempdir().unwrap();
		fake_core(dir.path(), Suspend::Answer).await;
		let cell = CoreCell::new(dir.path().into(), "0.0.0".into(), "missing-core".into(), None);

		let done = cell.suspend_all().await.unwrap();
		assert_eq!((done.suspended, done.not_suspended), (1, 0));
		let error = cell.link().await.err().expect("stopped until the relaunch");
		assert!(error.to_string().contains("stopping for an update"), "{error}");

		// The install failed: the app takes a core again.
		cell.resume_after_failed_update();
		assert!(cell.link().await.is_ok());
	}

	#[tokio::test]
	async fn a_quit_during_a_suspend_that_fails_stays_stopped() {
		let dir = tempfile::tempdir().unwrap();
		fake_core(dir.path(), Suspend::Hang).await;
		let cell =
			Arc::new(CoreCell::new(dir.path().into(), "0.0.0".into(), "missing-core".into(), None));
		cell.link().await.unwrap();
		let suspending = tokio::spawn({
			let cell = cell.clone();
			async move { cell.suspend_all().await }
		});
		cell.stop.subscribe().wait_for(|stop| *stop == Stop::Updating).await.unwrap();

		// "Stop all": the core closes under the suspend, which fails.
		cell.shutdown().await;
		assert!(suspending.await.unwrap().is_err());

		assert_eq!(*cell.stop.borrow(), Stop::Quit);
		assert!(cell.link().await.is_err());
	}
}
