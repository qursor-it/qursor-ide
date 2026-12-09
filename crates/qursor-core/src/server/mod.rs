//! The core's server: every terminal, served over an authenticated loopback
//! WebSocket (docs/superpowers/specs/2026-11-26-local-core-design.md §1, §3, §4).
//!
//! On Windows the core outlives the app: it leaves on its own once it has had
//! neither clients nor live terminals for `IDLE_EXIT` (design §1). Elsewhere it
//! lives as long as its clients: the last one gone, a grace for a webview
//! reload, then `kill_all` and out — today's kill-on-quit.

mod client;
mod phone;
pub mod record;
mod remote;
pub mod shell;
pub mod wiring;

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use serde::de::DeserializeOwned;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::{oneshot, watch, Notify};
use tokio_tungstenite::tungstenite::Message;
use tracing::{info, warn};
use zeroize::Zeroizing;

use self::client::Client;
use crate::error::{AppError, AppResult};
use crate::protocol::messages::{ClientType, ServerMsg};
use crate::services::agent_policy::Answer;
use crate::services::event_sink::{CoreEvent, EventSink};
use crate::services::ide::protocol::Mention;
use crate::services::ide::ui_state::UiSnapshot;
use crate::services::routines::Runner;
use crate::services::terminal::{LinkMode, ShellSpawnOpts, SpawnOpts};
use crate::services::{servers, ssh};

/// How long the core waits for a client after the last one left: a webview
/// reload (ADR-0059) reconnects well inside it.
pub const GRACE: Duration = Duration::from_secs(10);

/// How long a Windows core with neither clients nor live terminals stays (design §1).
pub const IDLE_EXIT: Duration = Duration::from_secs(30);

/// Whether the core keeps its terminals with no client to show them: on
/// Windows only, for now (issue #16 for macOS and Linux).
const KEEP_ALIVE: bool = cfg!(windows);

/// How often a `--parent-pid` is checked.
const PARENT_POLL: Duration = Duration::from_millis(500);

/// How often an idle SSH login is looked for (ADR-0105).
const SSH_REAP: Duration = Duration::from_secs(20);

/// How long `core.suspendAll` waits for the Claude sessions it killed to exit.
const SUSPEND_ALL_WAIT: Duration = Duration::from_secs(5);
/// Minutes idle before a Claude session may be suspended, when unset (ADR-0128).
const SUSPEND_DEFAULT_MINUTES: i64 = 15;

pub struct Config {
	pub data_dir: PathBuf,
	/// Without `KEEP_ALIVE`: the wait between the last client leaving and the kill.
	pub grace: Duration,
	/// With `KEEP_ALIVE`: the wait before an idle core leaves; `IDLE_EXIT`
	/// outside the tests.
	pub idle_exit: Duration,
	/// The process whose death ends the core, like the last client leaving.
	/// Ignored with `KEEP_ALIVE`: the core outlives the app.
	pub parent_pid: Option<u32>,
	/// `Some` runs the core as a server's service (ADR-0131): it migrates the
	/// database itself and never leaves for idleness or a parent. `None` is
	/// the app's child.
	pub service: Option<Service>,
}

#[derive(Debug, Clone, Default)]
pub struct Service {
	/// The loopback port to listen on; 0 picks one.
	pub port: u16,
	/// The `herdr-core` binary that runs the terminals (ADR-0131); `None`
	/// keeps the native PTY.
	pub herdr: Option<PathBuf>,
}

/// What a core with no client to show its terminals does.
#[derive(Debug, PartialEq, Eq)]
pub enum Idle {
	Stay,
	/// Leave once it has been idle `Config.idle_exit`; nothing is left to kill.
	ExitAfter,
	/// Kill every terminal and leave: today's kill-on-quit.
	KillAndExit,
}

/// The core's choice when it may be idle (design §1): `keep_alive` keeps it
/// up while a PTY lives (shells and SSH tabs included, suspended sessions not).
pub fn lifecycle_on_idle(live_ptys: usize, clients: usize, keep_alive: bool) -> Idle {
	if clients > 0 || (keep_alive && live_ptys > 0) {
		Idle::Stay
	} else if keep_alive {
		Idle::ExitAfter
	} else {
		Idle::KillAndExit
	}
}

pub struct Server {
	pub port: u16,
	pub secret: String,
	/// Fires once the terminals are dead and the server has stopped.
	pub exited: oneshot::Receiver<()>,
	shared: Arc<Shared>,
}

impl Server {
	/// Authenticated clients connected now.
	pub fn client_count(&self) -> usize {
		self.shared.clients.lock().len()
	}
}

pub(crate) struct Shared {
	core: wiring::Core,
	clients: Arc<Clients>,
	secret: String,
	host_id: String,
	grace: Duration,
	idle_exit: Duration,
	/// A service stays up with no client and no terminal.
	service: bool,
	/// Records a routine's fire when its session's PTY exists (ADR-0026 § 7).
	routines: Arc<Runner>,
	stop: watch::Sender<bool>,
	exited: Mutex<Option<oneshot::Sender<()>>>,
	/// Set before `kill_all`; written and read under the `clients` lock, so a
	/// join and the grace's last look cannot interleave.
	stopping: AtomicBool,
	/// `core.shutdown {keepTerminals}` on herdr: release instead of kill.
	keep_terminals: AtomicBool,
	/// Bumped by every client that joins, so a grace timer knows it was overtaken.
	joins: AtomicU64,
	next_client: AtomicU64,
	/// Taken by `shutdown`, which removes the icon before the process ends.
	#[cfg(all(windows, feature = "tray"))]
	tray: Mutex<Option<crate::tray::Tray>>,
	/// Rung by `counts_changed`.
	#[cfg(all(windows, feature = "tray"))]
	tray_dirty: Notify,
	/// The phone listener and its key (F52).
	phone: phone::Phone,
}

type Clients = Mutex<HashMap<u64, Arc<Client>>>;

/// The manager's events, out to the clients (§4).
struct WsSink {
	clients: Arc<Clients>,
	/// Rung on every terminal exit: the core may have just gone idle.
	pty_exited: Arc<Notify>,
}

impl EventSink for WsSink {
	fn emit(&self, event: CoreEvent) {
		let clients: Vec<Arc<Client>> = self.clients.lock().values().cloned().collect();
		if matches!(event, CoreEvent::TerminalExit(_)) {
			self.pty_exited.notify_one();
		}
		match event {
			// Terminal bytes are binary frames, and only for the clients attached.
			CoreEvent::TerminalData { terminal_id, bytes } => {
				for client in clients {
					client.output(&terminal_id, &bytes);
				}
			}
			event => {
				// A client that fell behind gets the last screen before the exit.
				if let CoreEvent::TerminalExit(exit) = &event {
					if let Some(screen) = &exit.final_screen {
						let drawn = std::cell::OnceCell::new();
						for client in &clients {
							if let Some(slot) = client.ended(&exit.id) {
								client.snapshot(slot, drawn.get_or_init(|| screen.snapshot()));
							}
						}
					}
				}
				let phones_see = phone::sees(&event);
				let text = match serde_json::to_string(&ServerMsg::Event(event)) {
					Ok(text) => tokio_tungstenite::tungstenite::Utf8Bytes::from(text),
					Err(error) => return warn!(%error, "could not encode an event"),
				};
				for client in clients {
					if client.phone.as_ref().is_none_or(|s| s.sees(phones_see)) {
						client.send(Message::Text(text.clone()));
					}
				}
			}
		}
	}

	fn emit_to_renderer(&self, event: CoreEvent, or_else: Box<dyn FnOnce() + '_>) {
		let clients = self.clients.lock();
		if !clients.values().any(|c| c.client_type == ClientType::Renderer) {
			// Under the lock a renderer joins under: what `or_else` queues, the
			// next one to join takes.
			return or_else();
		}
		drop(clients);
		self.emit(event);
	}
}

/// Bind on loopback and serve. Must run inside a tokio runtime, which the
/// manager keeps for its bridges.
pub async fn start(config: Config) -> anyhow::Result<Server> {
	let dir = record::core_dir(&config.data_dir)?;
	let host_id = record::host_id(&dir)?;
	let secret = record::new_secret()?;
	let clients = Arc::new(Clients::default());
	let pty_exited = Arc::new(Notify::new());
	let sink: Arc<dyn EventSink> =
		Arc::new(WsSink { clients: clients.clone(), pty_exited: pty_exited.clone() });
	let core = wiring::build_manager(&config.data_dir, config.service.as_ref(), sink.clone())?;
	let live = core.terminals.clone();
	let routines =
		Arc::new(Runner::new(core.db.clone(), sink, Arc::new(move || live.live_session_ids())));
	let listener =
		TcpListener::bind(("127.0.0.1", config.service.as_ref().map_or(0, |s| s.port))).await?;
	let port = listener.local_addr()?.port();
	let (exited_tx, exited) = oneshot::channel();
	let shared = Arc::new(Shared {
		core,
		clients,
		secret: secret.clone(),
		host_id,
		grace: config.grace,
		idle_exit: config.idle_exit,
		service: config.service.is_some(),
		routines,
		stop: watch::channel(false).0,
		exited: Mutex::new(Some(exited_tx)),
		stopping: AtomicBool::new(false),
		keep_terminals: AtomicBool::new(false),
		joins: AtomicU64::new(0),
		next_client: AtomicU64::new(1),
		#[cfg(all(windows, feature = "tray"))]
		tray: Mutex::new(None),
		#[cfg(all(windows, feature = "tray"))]
		tray_dirty: Notify::new(),
		phone: phone::Phone::new(dir.clone()),
	});
	shared.restore_phone_listener();
	tokio::spawn(accept(listener, shared.clone()));
	// A core nobody ever connects to leaves too; a service never does.
	shared.arm_idle();
	if KEEP_ALIVE {
		tokio::spawn(idle_on_exits(pty_exited, shared.clone()));
	} else if let (false, Some(pid)) = (shared.service, config.parent_pid) {
		tokio::spawn(watch_parent(pid, shared.clone()));
	}
	tokio::spawn(reap_ssh(shared.clone()));
	#[cfg(windows)]
	tokio::spawn(suspend_idle(shared.clone()));
	#[cfg(all(windows, feature = "tray"))]
	start_tray(&shared);
	info!(port, "qursor-core listening");
	Ok(Server { port, secret, exited, shared })
}

async fn accept(listener: TcpListener, shared: Arc<Shared>) {
	let mut stop = shared.stop.subscribe();
	loop {
		tokio::select! {
			_ = stop.wait_for(|stopped| *stopped) => return,
			accepted = listener.accept() => match accepted {
				Ok((stream, _)) => {
					tokio::spawn(client::serve(stream, shared.clone()));
				}
				Err(error) => warn!(%error, "accept failed"),
			},
		}
	}
}

async fn watch_parent(pid: u32, shared: Arc<Shared>) {
	while crate::services::ide::lockfile::pid_is_alive(pid) {
		tokio::time::sleep(PARENT_POLL).await;
	}
	info!(pid, "parent process gone; shutting down");
	shared.shutdown();
}

/// A terminal ending with no client connected may leave the core idle.
async fn idle_on_exits(pty_exited: Arc<Notify>, shared: Arc<Shared>) {
	let mut stop = shared.stop.subscribe();
	loop {
		tokio::select! {
			_ = stop.wait_for(|stopped| *stopped) => return,
			_ = pty_exited.notified() => {
				if shared.clients.lock().is_empty() {
					shared.arm_idle();
				}
				shared.counts_changed();
			}
		}
	}
}

/// The tray's thread, and the task that shows it, hides it and updates its
/// label (design §2).
#[cfg(all(windows, feature = "tray"))]
fn start_tray(shared: &Arc<Shared>) {
	let (me, runtime) = (shared.clone(), tokio::runtime::Handle::current());
	// "Stop all and quit" runs on the tray's thread; `shutdown` spawns.
	let quit = move || {
		let _runtime = runtime.enter();
		me.shutdown();
	};
	match crate::tray::Tray::start(quit) {
		Ok(tray) => {
			*shared.tray.lock() = Some(tray);
			tokio::spawn(update_tray(shared.clone()));
		}
		Err(error) => warn!("could not start the tray: {error:#}"),
	}
}

/// On every `counts_changed`, and every 30 s while shown.
#[cfg(all(windows, feature = "tray"))]
async fn update_tray(shared: Arc<Shared>) {
	use crate::protocol::messages::ClientType;
	use crate::tray::{tray_visible, tray_warmed_up, Command, TRAY_WARM_UP};
	const REFRESH: Duration = Duration::from_secs(30);
	let mut stop = shared.stop.subscribe();
	let started = tokio::time::Instant::now();
	loop {
		let clients = shared.clients.lock().values().filter(|c| c.is_desktop()).count();
		let terminals = &shared.core.terminals;
		let (active, suspended) = (terminals.live_count(), terminals.suspended().len());
		let warm = tray_warmed_up(shared.joins.load(Ordering::SeqCst) > 0, started.elapsed());
		let visible = warm && tray_visible(clients, active, suspended);
		if let Some(tray) = &*shared.tray.lock() {
			tray.send(if visible { Command::Show { active, suspended } } else { Command::Hide });
		}
		tokio::select! {
			_ = stop.wait_for(|stopped| *stopped) => return,
			_ = shared.tray_dirty.notified() => {}
			_ = tokio::time::sleep(REFRESH), if visible => {}
			_ = tokio::time::sleep_until(started + TRAY_WARM_UP), if !warm => {}
		}
	}
}

/// The last tab on a server closing ends its login (ADR-0105), unless a tunnel
/// still rides it.
async fn reap_ssh(shared: Arc<Shared>) {
	let mut stop = shared.stop.subscribe();
	loop {
		tokio::select! {
			_ = stop.wait_for(|stopped| *stopped) => return,
			_ = tokio::time::sleep(SSH_REAP) => {
				let core = &shared.core;
				core.ssh.reap(|id| core.terminals.has_ssh_for(id) || core.tunnels.uses(id));
			}
		}
	}
}

/// Idle Claude sessions are suspended (docs/superpowers/specs/2026-12-01-session-suspend-design.md §3).
/// Windows only: the suspension and its resume are proven there first.
#[cfg(windows)]
async fn suspend_idle(shared: Arc<Shared>) {
	use crate::models::SettingKey;
	use crate::services::routines::numeric_setting;
	const TICK: Duration = Duration::from_secs(30);
	let mut stop = shared.stop.subscribe();
	let mut tick = tokio::time::interval(TICK);
	loop {
		tokio::select! {
			_ = stop.wait_for(|stopped| *stopped) => return,
			_ = tick.tick() => {
				let core = &shared.core;
				// Read per tick, so a changed setting needs no restart. A setting
				// we cannot read suspends nothing this tick.
				let minutes = match core
					.db
					.read(|c| numeric_setting(c, SettingKey::SessionSuspendMinutes, SUSPEND_DEFAULT_MINUTES))
				{
					Ok(minutes) => minutes,
					Err(error) => {
						warn!(%error, "could not read the suspend setting");
						continue;
					}
				};
				let now = crate::services::usage::now_ms();
				core.terminals.suspend_idle(now, minutes);
			}
		}
	}
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct TerminalParams {
	terminal_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectParams {
	project_id: String,
}

fn parse<T: DeserializeOwned>(params: Value) -> AppResult<T> {
	serde_json::from_value(params).map_err(|e| AppError::InvalidInput(e.to_string()))
}

fn to_value(value: impl serde::Serialize) -> AppResult<Value> {
	serde_json::to_value(value).map_err(|e| AppError::Process(e.to_string()))
}

/// Off the runtime's threads, as the app's `commands::off_main`: a spawn runs
/// `which`, binds sockets and forks.
async fn blocking<T: Send + 'static>(
	f: impl FnOnce() -> AppResult<T> + Send + 'static,
) -> AppResult<T> {
	tokio::task::spawn_blocking(f).await.map_err(|e| AppError::Process(e.to_string()))?
}

impl Shared {
	/// `None` once the core is stopping. A renderer is told what waited for one
	/// (design §5b); its `server_info` still goes first, ahead of the queue.
	fn joined(&self, client: Arc<Client>) -> Option<u64> {
		let mut clients = self.clients.lock();
		if self.stopping.load(Ordering::SeqCst) {
			return None;
		}
		let id = self.next_client.fetch_add(1, Ordering::Relaxed);
		self.joins.fetch_add(1, Ordering::SeqCst);
		let renderer = client.client_type == ClientType::Renderer;
		if renderer {
			// Under the lock `emit_to_renderer` queues under: no start falls between.
			for start in self.core.terminals.pending_session_starts(Instant::now()) {
				client.reply(&ServerMsg::Event(CoreEvent::AgentSessionStart(start)));
			}
		}
		clients.insert(id, client.clone());
		if renderer {
			self.core.ui.set_renderer_connected(true);
		}
		drop(clients);
		if renderer {
			for confirm in self.core.confirmations.pending() {
				client.reply(&ServerMsg::Event(CoreEvent::AgentTerminalConfirm(confirm)));
			}
			// Never queued: re-announced while they wait, so a renderer that
			// closed on the dialog gets it back.
			for launch in self.core.terminals.delegations.pending_launches() {
				client.reply(&ServerMsg::Event(CoreEvent::AgentSessionStart(launch)));
			}
		}
		self.counts_changed();
		Some(id)
	}

	fn left(self: &Arc<Self>, id: u64) {
		let shows = |c: &Client| c.is_desktop();
		let mut clients = self.clients.lock();
		let gone = clients.remove(&id);
		if let Some(gone) = &gone {
			self.phone.end_offers_of(gone);
		}
		let empty = clients.is_empty();
		let last_app = gone.is_some_and(|c| shows(&c)) && !clients.values().any(|c| shows(c));
		// Under the lock `joined` sets it under.
		self.core.ui.set_renderer_connected(
			clients.values().any(|c| c.client_type == ClientType::Renderer),
		);
		drop(clients);
		// A master password is asked again once no app is left; open SSH logins
		// stay (design §5a). A keychain vault has nothing to lock.
		if last_app {
			self.core.vault.lock();
		}
		self.counts_changed();
		if empty {
			self.arm_idle();
		}
	}

	/// A client came or went, or a terminal ended: the tray may show, hide or
	/// relabel.
	fn counts_changed(&self) {
		#[cfg(all(windows, feature = "tray"))]
		self.tray_dirty.notify_one();
	}

	/// Look again after the wait, then shut down if `lifecycle_on_idle` says so
	/// and no client joined meanwhile. The look comes after the wait, not before:
	/// a terminal may start or end during it.
	fn arm_idle(self: &Arc<Self>) {
		if self.service {
			return;
		}
		let joins = self.joins.load(Ordering::SeqCst);
		let wait = if KEEP_ALIVE { self.idle_exit } else { self.grace };
		let me = self.clone();
		tokio::spawn(async move {
			tokio::time::sleep(wait).await;
			{
				let clients = me.clients.lock();
				if me.joins.load(Ordering::SeqCst) != joins {
					return;
				}
				let live = me.core.terminals.live_count();
				match lifecycle_on_idle(live, clients.len(), KEEP_ALIVE) {
					Idle::Stay => return,
					Idle::ExitAfter => info!("no client and no terminal; leaving"),
					Idle::KillAndExit => info!("no client came back; shutting down"),
				}
				me.stopping.store(true, Ordering::SeqCst);
			}
			me.shutdown();
		});
	}

	/// Kill every terminal, stop serving, signal `exited`. Once.
	fn shutdown(self: &Arc<Self>) {
		// Under the lock, so it orders with `joined`.
		let clients = self.clients.lock();
		self.stopping.store(true, Ordering::SeqCst);
		drop(clients);
		let Some(exited) = self.exited.lock().take() else { return };
		let me = self.clone();
		tokio::spawn(async move {
			let terminals = me.core.terminals.clone();
			let keep = me.keep_terminals.load(Ordering::SeqCst);
			let stop = move || if keep { terminals.release_all() } else { terminals.kill_all() };
			if let Err(error) = tokio::task::spawn_blocking(stop).await {
				warn!(%error, "kill_all failed");
			}
			#[cfg(all(windows, feature = "tray"))]
			{
				let tray = me.tray.lock().take();
				if let Some(tray) = tray {
					if let Err(error) = tokio::task::spawn_blocking(move || tray.quit()).await {
						warn!(%error, "removing the tray failed");
					}
				}
			}
			me.core.ssh.disconnect_all();
			me.stop.send_replace(true);
			// Each connection flushes what is queued for it, then leaves: the
			// process ends on `exited`.
			let deadline = Instant::now() + client::FLUSH_ON_STOP;
			while !me.clients.lock().is_empty() && Instant::now() < deadline {
				tokio::time::sleep(Duration::from_millis(10)).await;
			}
			let _ = exited.send(());
		});
	}

	/// A shell tab on a server, as the app's `server_open_shell`. An unknown host
	/// key comes back as `AppError::HostKey(fingerprint)`; the client asks the
	/// human and calls again with `acceptFingerprint`.
	async fn open_shell(
		&self,
		server_id: String,
		client_key: String,
		cols: u16,
		rows: u16,
		accept_fingerprint: Option<String>,
	) -> AppResult<String> {
		let terminals = &self.core.terminals;
		let server = self.core.db.with(|c| servers::get(c, &server_id))?;
		let label = server.start_dir.clone().unwrap_or_else(|| "~".into());
		if server.auth == "system" {
			let argv = servers::system_argv(&server);
			return terminals.spawn_ssh_command(&server.id, client_key, argv, cols, rows);
		}
		let vault = self.core.vault.clone();
		let for_target = server.clone();
		let conn = self
			.core
			.ssh
			.connection(
				&server.id,
				|| async move { servers::target_for(&for_target, &vault) },
				accept_fingerprint,
			)
			.await?;
		// Persistent only where the server has tmux (F49).
		let tmux = if server.persistent && self.core.files.has_tmux(&server.id).await {
			Some(ssh::tmux_name(&client_key))
		} else {
			None
		};
		let channel =
			ssh::open_shell(&conn, cols, rows, server.start_dir.as_deref(), tmux.as_deref())
				.await?;
		let (master, child) = ssh::pty::bridge(channel, cols, rows);
		let id = terminals.attach_ssh(&server.id, client_key, &label, master, child)?;
		if let Some(name) = tmux {
			terminals.set_tmux(&id, name);
		}
		Ok(id)
	}

	/// End a persistent tab's tmux session (F49), as the app's `server_end_tab`.
	async fn end_tab(&self, server_id: String, client_key: String) -> AppResult<()> {
		let server = self.core.db.with(|c| servers::get(c, &server_id))?;
		if !server.persistent || server.auth == "system" {
			return Ok(());
		}
		let name = ssh::tmux_name(&client_key);
		self.core
			.files
			.with(&server_id, |conn, _| async move {
				let ch = conn
					.channel_open_session()
					.await
					.map_err(|e| AppError::Remote(e.to_string()))?;
				// Best effort: a session that is already gone is the outcome wanted.
				let _ = ch
					.exec(true, format!("tmux kill-session -t {} 2>/dev/null", ssh::quote(&name)))
					.await;
				Ok(())
			})
			.await
	}

	/// The RPC methods (§3): the app's terminal commands, by their wire names.
	async fn rpc(
		self: &Arc<Self>,
		client: &Arc<Client>,
		method: &str,
		params: Value,
	) -> AppResult<Value> {
		let terminals = &self.core.terminals;
		match method {
			"terminal.spawn" => {
				let opts: SpawnOpts = parse(params)?;
				let (terminals, routines) = (terminals.clone(), self.routines.clone());
				let (db, pending_seen) = (self.core.db.clone(), self.core.pending_seen.clone());
				let (id, agent) = blocking(move || {
					let session_id = opts.session_id.clone();
					let prompted = opts.initial_prompt.as_deref().is_some_and(|p| !p.is_empty());
					let delegated = terminals
						.delegations
						.begin(&opts, |parent| terminals.can_start_delegate(parent))?;
					let result = terminals.spawn(opts);
					if delegated {
						terminals.delegations.started(&session_id, result.is_ok());
					}
					let id = result?;
					// A handoff back has reached its target (ADR-0152). A live
					// session refuses a prompt, so this spawn is the one carrying it.
					if prompted {
						if let Err(error) =
							pending_seen.commit(&db, &session_id, crate::services::usage::now_ms())
						{
							warn!(%error, session = %session_id, "could not record a handoff's seen mark");
						}
					}
					let agent = terminals.agent_of_terminal(&id);
					// The PTY exists: this is where a routine's fire becomes a run.
					routines.mark_started(&session_id, crate::epoch_ms());
					Ok((id, agent))
				})
				.await?;
				self.counts_changed();
				let slot = client.attach(&id)?;
				Ok(json!({ "id": id, "agent": agent, "slot": slot }))
			}
			"shell.spawn" => {
				let opts: ShellSpawnOpts = parse(params)?;
				let terminals = terminals.clone();
				let id = blocking(move || terminals.spawn_shell(opts)).await?;
				self.counts_changed();
				let slot = client.attach(&id)?;
				Ok(json!({ "id": id, "slot": slot }))
			}
			"terminal.attach" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					terminal_id: String,
					#[serde(default)]
					snapshot: bool,
				}
				let P { terminal_id, snapshot } = parse(params)?;
				if !snapshot {
					if !terminals.list().iter().any(|t| t.id == terminal_id) {
						return Err(AppError::NotFound(format!("terminal {terminal_id}")));
					}
					return Ok(json!({ "slot": client.attach(&terminal_id)? }));
				}
				// Queued ahead of any output for the slot and of this response,
				// which share the client's one queue.
				let slot = terminals.attach_with_snapshot(&terminal_id, |bytes| {
					// A slot already streaming has had this screen: a snapshot on it
					// would draw the screen twice.
					if client.slot_of(&terminal_id).is_some() {
						return Err(AppError::InvalidInput(format!(
							"terminal {terminal_id} is already attached"
						)));
					}
					let slot = client.attach(&terminal_id)?;
					client.snapshot(slot, &bytes);
					Ok(slot)
				})?;
				Ok(json!({ "slot": slot }))
			}
			"terminal.detach" => {
				#[derive(Deserialize)]
				struct P {
					slot: u16,
				}
				let P { slot } = parse(params)?;
				client.detach(slot);
				Ok(Value::Null)
			}
			"terminal.kill" => {
				#[derive(Deserialize)]
				struct P {
					id: String,
				}
				let P { id } = parse(params)?;
				// A herdr kill waits for the program, and then its session, to end.
				let terminals = terminals.clone();
				blocking(move || terminals.kill(&id)).await?;
				Ok(Value::Null)
			}
			"terminal.list" => to_value(terminals.list()),
			"terminal.suspended" => to_value(terminals.suspended()),
			"terminal.retainSuspended" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					session_ids: Vec<String>,
				}
				let P { session_ids } = parse(params)?;
				let terminals = terminals.clone();
				blocking(move || {
					terminals.retain_suspended(&session_ids);
					Ok(())
				})
				.await?;
				self.counts_changed();
				Ok(Value::Null)
			}
			"terminal.visibility" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					terminal_id: String,
					visible: bool,
				}
				let P { terminal_id, visible } = parse(params)?;
				client.set_visible(&self.core.ui, &terminal_id, visible);
				Ok(Value::Null)
			}
			"shell.killForProject" => {
				let ProjectParams { project_id } = parse(params)?;
				let terminals = terminals.clone();
				blocking(move || {
					terminals.kill_shells_for_project(&project_id);
					Ok(())
				})
				.await?;
				Ok(Value::Null)
			}
			"session.start" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					project_id: String,
					agent: Option<String>,
					fresh: Option<bool>,
				}
				let P { project_id, agent, fresh } = parse(params)?;
				let (terminals, db) = (terminals.clone(), self.core.db.clone());
				let id = blocking(move || {
					let folder = db
						.with(|conn| crate::services::workspace::project_path(conn, &project_id))?;
					terminals.next_session_id(
						&project_id,
						&folder,
						agent.as_deref(),
						fresh.unwrap_or(false),
					)
				})
				.await?;
				Ok(Value::String(id))
			}
			// "Continue with…" (F53, ADR-0150): the source's transcript as the
			// target agent's first message, under a fresh id the renderer spawns.
			"session.handoff" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					project_id: String,
					session_id: String,
					agent: String,
				}
				let P { project_id, session_id, agent } = parse(params)?;
				let (terminals, db) = (terminals.clone(), self.core.db.clone());
				let pending_seen = self.core.pending_seen.clone();
				blocking(move || {
					use crate::services::handoff;
					use crate::services::sessions;
					use crate::services::terminal::Delivery;
					let folder = db
						.with(|conn| crate::services::workspace::project_path(conn, &project_id))?;
					let target = crate::agents::descriptor(&agent)
						.ok_or_else(|| AppError::InvalidInput(format!("unknown agent {agent}")))?;
					let source = terminals.handoff_source(&project_id, &session_id)?;
					if source.agent.id == target.id {
						return Err(AppError::InvalidInput(format!(
							"this session already runs in {}",
							target.display_name
						)));
					}
					let position =
						handoff::position(source.agent.id, &source.transcript, &session_id);
					let title = sessions::title(&db, &session_id)?.unwrap_or_default();
					let (budget, shape) = terminals.handoff_limits(target);
					// Back to a session of this agent earlier in the chain (ADR-0152):
					// only what it has not seen, into that session. One whose
					// transcript is gone gets a new session, as before.
					let earlier = match sessions::handoff_target(&db, &session_id, target.id)? {
						Some(id) => match terminals.handoff_source(&project_id, &id) {
							Ok(found) => Some((id, found)),
							Err(AppError::InvalidInput(_)) => None,
							Err(e) => return Err(e),
						},
						None => None,
					};
					let since = earlier.as_ref().map(|(id, _)| {
						let from = sessions::seen_to(&db, id, &session_id)?.unwrap_or(0);
						Ok::<_, AppError>(handoff::Since { from, target: id.as_str() })
					});
					let rendered = handoff::render(
						source.agent.id,
						&session_id,
						&source.transcript,
						&title,
						budget,
						shape,
						since.transpose()?,
					)
					.map_err(|e| {
						AppError::Process(format!("could not read the transcript: {e}"))
					})?;
					let now = crate::services::usage::now_ms();
					let (id, live_cwd, resumed, delivered) = match earlier {
						Some((id, found)) => {
							use crate::models::SettingKey;
							use crate::services::routines::numeric_setting;
							// The suspend rule's idle time (ADR-0128); with suspend
							// off, its default still guards a draft.
							let minutes = db.read(|c| {
								numeric_setting(
									c,
									SettingKey::SessionSuspendMinutes,
									SUSPEND_DEFAULT_MINUTES,
								)
							})?;
							let minutes =
								if minutes <= 0 { SUSPEND_DEFAULT_MINUTES } else { minutes };
							let delivery = terminals.restart_for_prompt(
								&id,
								&rendered.prompt,
								now,
								minutes,
							)?;
							// Only a queued prompt has arrived. Any other waits for the
							// renderer's resume to spawn with it.
							if delivery == Delivery::Queued {
								sessions::record_seen(&db, &id, &session_id, position, now)?;
							} else {
								pending_seen.hold(&id, &session_id, position);
							}
							(id, found.cwd, true, delivery == Delivery::Queued)
						}
						None => {
							// Recorded before the renderer spawns: a spawn that then
							// fails leaves a row for an id no session ever took,
							// which nothing lists.
							let id = terminals.next_session_id(
								&project_id,
								&folder,
								Some(&agent),
								true,
							)?;
							sessions::record_handoff(
								&db,
								&id,
								&session_id,
								source.agent.id,
								position,
								now,
							)?;
							(id, source.cwd.clone(), false, false)
						}
					};
					// A resumed session keeps its own folder and checkout.
					let worktree = sessions::worktree(&db, if resumed { &id } else { &session_id });
					let cwd =
						live_cwd.or_else(|| worktree.as_ref().map(PathBuf::from)).unwrap_or(folder);
					Ok(json!({
						"sessionId": id,
						"agent": target.id,
						"prompt": rendered.prompt,
						"cwd": cwd,
						"worktree": worktree,
						"omitted": rendered.omitted,
						"resumed": resumed,
						"delivered": delivered,
					}))
				})
				.await
			}
			"session.handoffOrigin" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					session_id: String,
				}
				let P { session_id } = parse(params)?;
				let db = self.core.db.clone();
				to_value(
					blocking(move || crate::services::sessions::handoff_origin(&db, &session_id))
						.await?,
				)
			}
			// A host's project: the folder must exist on this machine (ADR-0136).
			"project.add" => {
				#[derive(Deserialize)]
				struct P {
					path: String,
				}
				let P { path } = parse(params)?;
				let db = self.core.db.clone();
				to_value(
					blocking(move || crate::services::workspace::add_project_in(&db, &path))
						.await?,
				)
			}
			"project.list" => {
				let db = self.core.db.clone();
				to_value(
					blocking(move || db.read(crate::services::workspace::list_projects_in)).await?,
				)
			}
			"delegations.list" => {
				let ProjectParams { project_id } = parse(params)?;
				to_value(terminals.delegations.list(&project_id))
			}
			"delegations.resolve" => {
				#[derive(Deserialize)]
				struct P {
					id: String,
					approve: bool,
				}
				let P { id, approve } = parse(params)?;
				let start = terminals
					.delegations
					.decide(&id, approve, |parent| terminals.can_start_delegate(parent))?;
				to_value(start)
			}
			"ide.reportUi" => {
				let snapshot: UiSnapshot = parse(params)?;
				self.core.ui.set(snapshot);
				Ok(Value::Null)
			}
			"ide.resync" => {
				terminals.resync_ide_status();
				Ok(Value::Null)
			}
			"ide.mention" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					session_id: String,
					mentions: Vec<Mention>,
				}
				let P { session_id, mentions } = parse(params)?;
				let terminals = terminals.clone();
				blocking(move || terminals.mention(&session_id, &mentions)).await?;
				Ok(Value::Null)
			}
			"server.openShell" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					server_id: String,
					client_key: String,
					cols: u16,
					rows: u16,
					accept_fingerprint: Option<String>,
				}
				let p: P = parse(params)?;
				let id = self
					.open_shell(p.server_id, p.client_key, p.cols, p.rows, p.accept_fingerprint)
					.await?;
				self.counts_changed();
				let slot = client.attach(&id)?;
				Ok(json!({ "id": id, "slot": slot }))
			}
			"server.endTab" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					server_id: String,
					client_key: String,
				}
				let P { server_id, client_key } = parse(params)?;
				self.end_tab(server_id, client_key).await?;
				Ok(Value::Null)
			}
			"agentTerminal.link" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					terminal_id: String,
					session_id: String,
					mode: LinkMode,
				}
				let P { terminal_id, session_id, mode } = parse(params)?;
				terminals.link_agent(&terminal_id, &session_id, mode)?;
				Ok(Value::Null)
			}
			"agentTerminal.links" => to_value(terminals.agent_links()),
			"agentTerminal.unlink" => {
				let TerminalParams { terminal_id } = parse(params)?;
				terminals.unlink_agent(&terminal_id);
				Ok(Value::Null)
			}
			"agentTerminal.answer" => {
				#[derive(Deserialize)]
				struct P {
					id: String,
					run: bool,
					command: Option<String>,
				}
				let P { id, run, command } = parse(params)?;
				let answer = match (run, command.filter(|c| !c.trim().is_empty())) {
					(false, _) => Answer::Refuse,
					(true, Some(c)) => Answer::RunEdited(c),
					(true, None) => Answer::Run,
				};
				if !self.core.confirmations.answer(&id, answer) {
					return Err(AppError::NotFound(
						"that confirmation is no longer waiting".into(),
					));
				}
				Ok(Value::Null)
			}
			// The password crosses once, on the authenticated socket, and is
			// never logged (§5a); no answer carries a secret.
			"vault.status" => to_value(self.core.vault.status()),
			"vault.unlock" => {
				#[derive(Deserialize)]
				struct P {
					password: String,
				}
				let password = Zeroizing::new(parse::<P>(params)?.password);
				self.core.vault.unlock(&password)?;
				to_value(self.core.vault.status())
			}
			"vault.lock" => {
				self.core.vault.lock();
				to_value(self.core.vault.status())
			}
			"vault.setMasterPassword" => {
				#[derive(Deserialize)]
				struct P {
					password: Option<String>,
				}
				let password = parse::<P>(params)?.password.map(Zeroizing::new);
				self.core.vault.set_master_password(password.as_deref().map(String::as_str))?;
				to_value(self.core.vault.status())
			}
			// The OpenCode Go key lives in this vault; the app asks here for its
			// source, its status and the reading for its usage panel (§5a).
			"usage.go" => {
				let me = self.clone();
				to_value(
					blocking(move || Ok(me.core.go.report(&me.core.db, &me.core.usage))).await?,
				)
			}
			"usage.setGoKey" => {
				#[derive(Deserialize)]
				struct P {
					key: Option<String>,
				}
				let key = parse::<P>(params)?.key.map(Zeroizing::new);
				let me = self.clone();
				to_value(
					blocking(move || {
						let core = &me.core;
						core.go.set_key(key.as_deref().map(String::as_str), &core.usage)?;
						Ok(core.go.report(&core.db, &core.usage))
					})
					.await?,
				)
			}
			"attention.focus" => {
				#[derive(Deserialize)]
				struct P {
					focused: bool,
				}
				let P { focused } = parse(params)?;
				self.core.attention.set_focused(focused);
				Ok(Value::Null)
			}
			// `sessionIds`: both ids of an adopted session, for the app's indexer
			// and routines, which must not touch a live one.
			"core.counts" => Ok(json!({
				"live": terminals.live_count(),
				"working": terminals.working_count(),
				"agents": terminals.agent_count(),
				"sessionIds": terminals.live_session_ids(),
			})),
			// A footer shell whose own directory has gone (ADR-0032); the app's
			// scan is the trigger.
			"shell.reapMissingCwd" => {
				let terminals = terminals.clone();
				blocking(move || {
					terminals.reap_shells_with_missing_cwd();
					Ok(())
				})
				.await?;
				Ok(Value::Null)
			}
			// Both stop the core, but only once their reply is queued: the request
			// task calls `shutdown` (`client::on_text`).
			"core.shutdown" => {
				#[derive(Deserialize)]
				#[serde(rename_all = "camelCase")]
				struct P {
					keep_terminals: bool,
				}
				let P { keep_terminals } = parse(params)?;
				// Only herdr-core can keep a program without this process (ADR-0131).
				if keep_terminals && !terminals.has_herdr() {
					return Err(AppError::InvalidInput(
						"keeping terminals needs the herdr backend".into(),
					));
				}
				self.keep_terminals.store(keep_terminals, Ordering::SeqCst);
				Ok(Value::Null)
			}
			// A restart to update: every Claude session is saved as suspended,
			// then the core stops as for `core.shutdown`.
			"core.suspendAll" => {
				let terminals = terminals.clone();
				let done = blocking(move || Ok(terminals.suspend_all(SUSPEND_ALL_WAIT))).await?;
				Ok(json!({ "suspended": done.suspended, "notSuspended": done.not_suspended }))
			}
			other if other.starts_with("phone.") => {
				match self.phone_desk_rpc(client, other, params).await {
					Some(result) => result,
					None => Err(AppError::NotFound(format!("method {other}"))),
				}
			}
			other => match self.remote_rpc(other, params).await {
				Some(result) => result,
				None => Err(AppError::NotFound(format!("method {other}"))),
			},
		}
	}
}

#[cfg(test)]
mod tests {
	// `core`, `join` and `next_json` here are a second harness next to the one in
	// `tests/core_ws.rs`, on purpose: these tests reach into `server.shared`
	// in-process, which an integration test (a separate crate that cannot see
	// `cfg(test)` items or private fields) cannot; those drive the core over its
	// socket like a real client.
	use futures_util::{SinkExt, StreamExt};
	use tokio::net::TcpStream;
	use tokio_tungstenite::WebSocketStream;

	use super::*;
	use crate::services::agent_policy::ConfirmEvent;
	use crate::services::terminal::SessionStart;
	use crate::test_support::runtime;

	type Ws = WebSocketStream<TcpStream>;

	async fn core() -> (Server, tempfile::TempDir) {
		let dir = tempfile::TempDir::new().unwrap();
		// A default profile with a folder: an agent's IDE lockfile goes under it,
		// not under the working directory.
		let db = crate::db::Db::open(dir.path()).unwrap();
		crate::services::profiles::ensure_default(&db, &dir.path().join("claude")).unwrap();
		let long = Duration::from_secs(600);
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: long,
			idle_exit: long,
			parent_pid: None,
			service: None,
		};
		(start(config).await.unwrap(), dir)
	}

	/// A client past its `server_info`.
	async fn join(server: &Server, client_type: &str) -> Ws {
		let port = server.port;
		let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
		let url = format!("ws://127.0.0.1:{port}/");
		let (mut ws, _) = tokio_tungstenite::client_async(url.as_str(), stream).await.unwrap();
		let hello = json!({"type":"hello","secret":server.secret,"clientId":"t",
			"clientType":client_type,"protocolVersion":1,"appVersion":"test","capabilities":[]});
		ws.send(Message::Text(hello.to_string().into())).await.unwrap();
		assert_eq!(next_json(&mut ws).await["type"], "server_info");
		ws
	}

	async fn next_json(ws: &mut Ws) -> Value {
		loop {
			match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
				Ok(Some(Ok(Message::Text(t)))) => return serde_json::from_str(&t).unwrap(),
				Ok(Some(Ok(_))) => continue,
				other => panic!("no JSON frame: {other:?}"),
			}
		}
	}

	#[test]
	fn a_shown_tab_is_suspendable_once_its_client_disconnects() {
		use crate::services::terminal::SpawnOpts;
		runtime().block_on(async {
			let (server, _dir) = core().await;
			let terminals = &server.shared.core.terminals;
			#[cfg(unix)]
			let argv = vec!["/bin/sh".into(), "-c".into(), "sleep 30".into()];
			#[cfg(windows)]
			let argv = vec!["cmd".into(), "/c".into(), "ping -n 31 127.0.0.1 >nul".into()];
			let id = terminals
				.spawn_with_argv(
					SpawnOpts {
						session_id: "11111111-2222-3333-4444-555555555555".into(),
						project_id: "11111111-aaaa-4bbb-8ccc-dddddddddddd".into(),
						cwd: None,
						cols: 80,
						rows: 24,
						initial_prompt: None,
						agent: None,
						client_key: None,
					},
					Some(argv),
				)
				.unwrap();
			terminals.mark_idle_finished(&id);
			let mut renderer = join(&server, "renderer").await;
			let shown = json!({"type":"request","requestId":1,"method":"terminal.visibility",
				"params":{"terminalId":id,"visible":true}});
			renderer.send(Message::Text(shown.to_string().into())).await.unwrap();
			assert_eq!(next_json(&mut renderer).await["type"], "response");
			let later = crate::services::usage::now_ms() + 16 * 60_000;
			assert_eq!(terminals.suspend_idle(later, 15), 0);
			drop(renderer);
			let started = std::time::Instant::now();
			while terminals.suspend_idle(later, 15) == 0 {
				assert!(started.elapsed() < Duration::from_secs(10), "still shown");
				tokio::time::sleep(Duration::from_millis(20)).await;
			}
			// The killed process is gone, so its lockfile and its sleep are too.
			let started = std::time::Instant::now();
			while !terminals.list().is_empty() {
				assert!(started.elapsed() < Duration::from_secs(10), "{id} never exited");
				tokio::time::sleep(Duration::from_millis(20)).await;
			}
			server.shared.shutdown();
		});
	}

	#[test]
	fn session_start_without_a_client_is_delivered_to_the_next_one() {
		runtime().block_on(async {
			let (server, _dir) = core().await;
			// A CLI shows no session: the start waits for a renderer.
			let _cli = join(&server, "cli").await;
			server.shared.core.terminals.request_session_start(SessionStart {
				delegation_id: None,
				parent_session_id: None,
				auto_approved: false,
				project_id: "p1".into(),
				agent: "claude".into(),
				prompt: "Review the diff".into(),
				cwd: "/p1".into(),
			});
			let mut renderer = join(&server, "renderer").await;
			let event = next_json(&mut renderer).await;
			assert_eq!(event["event"], "agentSessionStart", "{event}");
			assert_eq!(event["payload"]["prompt"], "Review the diff");
			let left = server.shared.core.terminals.pending_session_starts(Instant::now());
			assert!(left.is_empty());
			server.shared.shutdown();
		});
	}

	#[test]
	fn pending_policy_confirmation_is_reannounced_on_join() {
		runtime().block_on(async {
			let (server, _dir) = core().await;
			let confirmations = server.shared.core.confirmations.clone();
			let asking = confirmations.clone();
			let ask = std::thread::spawn(move || {
				let ev = ConfirmEvent {
					id: "c1".into(),
					server_id: "s1".into(),
					server_name: "web".into(),
					terminal_id: "t1".into(),
					session_id: "sess".into(),
					command: "systemctl restart nginx".into(),
					keys: false,
					editable: true,
					production: false,
				};
				matches!(asking.ask(ev, |_| {}), Answer::Refuse)
			});
			while confirmations.pending().is_empty() {
				tokio::time::sleep(Duration::from_millis(10)).await;
			}
			let mut renderer = join(&server, "renderer").await;
			let event = next_json(&mut renderer).await;
			assert_eq!(event["event"], "agentTerminalConfirm", "{event}");
			assert_eq!(event["payload"]["id"], "c1");
			assert!(confirmations.answer("c1", Answer::Refuse));
			assert!(ask.join().unwrap());
			server.shared.shutdown();
		});
	}

	#[test]
	fn a_pending_delegation_is_reannounced_once_on_join() {
		runtime().block_on(async {
			let (server, _dir) = core().await;
			let terminals = &server.shared.core.terminals;
			let start = SessionStart {
				delegation_id: None,
				parent_session_id: None,
				auto_approved: false,
				project_id: "p1".into(),
				agent: "claude".into(),
				prompt: "Review the diff".into(),
				cwd: "/p1".into(),
			};
			// As the delegation tool does: record it, then announce its launch with
			// no renderer to see it.
			let launch = terminals.delegations.request("parent", start).unwrap();
			terminals.request_session_start(launch.clone());
			let mut renderer = join(&server, "renderer").await;
			let msg = json!({"type":"request","requestId":1,"method":"core.counts","params":null});
			renderer.send(Message::Text(msg.to_string().into())).await.unwrap();
			// Everything re-announced is queued ahead of this response.
			let mut starts = Vec::new();
			loop {
				let v = next_json(&mut renderer).await;
				if v["requestId"] == 1 {
					break;
				}
				if v["event"] == "agentSessionStart" {
					starts.push(v["payload"]["delegationId"].clone());
				}
			}
			assert_eq!(starts, [json!(launch.delegation_id)]);
			server.shared.shutdown();
		});
	}

	#[test]
	fn lifecycle_on_idle_by_platform() {
		// (live PTYs, clients, keep_alive) -> what the core does.
		let cases = [
			// Windows: the core outlives the app while it has terminals.
			(0, 0, true, Idle::ExitAfter),
			(2, 0, true, Idle::Stay),
			(0, 1, true, Idle::Stay),
			(2, 1, true, Idle::Stay),
			// Elsewhere: no client means kill and leave, terminals or not.
			(0, 0, false, Idle::KillAndExit),
			(2, 0, false, Idle::KillAndExit),
			(0, 1, false, Idle::Stay),
			(2, 1, false, Idle::Stay),
		];
		for (live, clients, keep_alive, want) in cases {
			assert_eq!(
				lifecycle_on_idle(live, clients, keep_alive),
				want,
				"{live} {clients} {keep_alive}"
			);
		}
	}

	/// The app's local core reaches a server's core over SSH (ADR-0131, P2):
	/// `host.connect` reads its record, forwards a loopback port, and the
	/// endpoint it returns takes a `hello`.
	#[cfg(unix)]
	#[test]
	fn host_connect_reaches_a_service_core_through_ssh() {
		use crate::services::servers;
		use crate::services::ssh::{connect, test_sshd, Auth, KnownHosts, SshError, Target};
		let d = test_sshd::start();
		runtime().block_on(async {
			// The server's core, as `--service` runs it, with its record written.
			let svc_dir = tempfile::TempDir::new().unwrap();
			let long = Duration::from_secs(600);
			let svc = start(Config {
				data_dir: svc_dir.path().to_path_buf(),
				grace: long,
				idle_exit: long,
				parent_pid: None,
				service: Some(Service::default()),
			})
			.await
			.unwrap();
			let record = record::Record {
				pid: std::process::id(),
				protocol_version: crate::protocol::PROTOCOL_VERSION,
				app_version: "test".into(),
				port: svc.port,
				secret: svc.secret.clone(),
			};
			record::write(&record::core_dir(svc_dir.path()).unwrap(), &record).unwrap();

			// The app's core, with the server saved and its key trusted once.
			let (local, dir) = core().await;
			let target = Target {
				host: "127.0.0.1".into(),
				port: d.port,
				user: d.user.clone(),
				auth: Auth::KeyFile { path: d.key.clone(), passphrase: None },
			};
			let known = KnownHosts::for_user(servers::known_hosts_path(dir.path()));
			if let Err(SshError::UnknownHost { fingerprint }) = connect(&target, &known, None).await
			{
				connect(&target, &known, Some(fingerprint)).await.expect("trust");
			}
			let input: crate::models::ServerInput = serde_json::from_value(json!({
				"name": "vps", "host": "127.0.0.1", "port": d.port, "username": d.user,
				"environment": "dev", "agentPolicy": "confirm", "auth": "keyFile",
				"keyPath": d.key.to_string_lossy(),
			}))
			.unwrap();
			let shared = &local.shared;
			let saved =
				shared.core.db.with(|c| servers::save(c, &shared.core.vault, &input, 0)).unwrap();

			let ep = shared
				.remote_rpc(
					"host.connect",
					json!({"serverId": saved.id, "dataDir": svc_dir.path()}),
				)
				.await
				.expect("a remote method")
				.expect("host.connect");
			assert_eq!(ep["hostId"], saved.id.as_str());
			let url = ep["url"].as_str().unwrap();
			let port: u16 =
				url.trim_start_matches("ws://127.0.0.1:").trim_end_matches('/').parse().unwrap();
			assert_ne!(port, svc.port, "the client goes through the tunnel, not straight");
			let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
			let (mut ws, _) = tokio_tungstenite::client_async(url, stream).await.unwrap();
			let hello = json!({"type":"hello","secret":ep["secret"],"clientId":"t",
				"clientType":"cli","protocolVersion":1,"appVersion":"test","capabilities":[]});
			ws.send(Message::Text(hello.to_string().into())).await.unwrap();
			let info = next_json(&mut ws).await;
			assert_eq!(info["features"], json!(["service"]), "{info}");

			// No record there: "no core", which the client does not retry (ADR-0132).
			let missing = shared
				.remote_rpc(
					"host.connect",
					json!({"serverId": saved.id, "dataDir": "/nonexistent-qursor"}),
				)
				.await
				.expect("a remote method");
			assert!(matches!(missing, Err(crate::error::AppError::NotFound(_))), "{missing:?}");
		});
	}
}
