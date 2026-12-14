//! One client connection: the handshake, its queue, its slots
//! (docs/superpowers/specs/2026-11-26-local-core-design.md §3, §4).

use std::collections::{HashMap, HashSet};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Arc;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use parking_lot::Mutex;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, Notify};
use tokio_tungstenite::accept_hdr_async;
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::header::ORIGIN;
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::frame::{coding::CloseCode, CloseFrame};
use tokio_tungstenite::tungstenite::Message;
use tracing::{debug, warn};

use super::Shared;
use crate::error::{AppError, AppResult};
use crate::protocol::frame::{self, Op};
use crate::protocol::messages::{ClientMsg, ClientType, ServerMsg};
use crate::protocol::PROTOCOL_VERSION;
use crate::services::agent_tools::tokens_match;
use crate::services::ide::ui_state::UiState;
use crate::services::terminal::{TerminalId, TerminalManager};

/// Past this much waiting to be written, the connection is closed: the PTY
/// never waits for a slow client (§4).
pub(crate) const MAX_QUEUED: usize = 8 * 1024 * 1024;

/// Past this much queued, a client that can be caught up stops getting a
/// slot's live output; under [`CAUGHT_UP_AT`] it gets the screen afresh
/// (ADR-0147). Room for a whole snapshot between the two, so a catch-up never
/// puts the client behind again on its own.
pub(crate) const CATCH_UP_AT: usize =
	CAUGHT_UP_AT + crate::services::screen::SNAPSHOT_MAX + 1024 * 1024;
const CAUGHT_UP_AT: usize = 1024 * 1024;
// The backstop stays above the mark, or nobody is ever caught up.
const _: () = assert!(CATCH_UP_AT < MAX_QUEUED);

/// Two of the client's 10 s ping windows with nothing arriving (§3).
const SILENCE: Duration = Duration::from_secs(20);

/// How long a stopping core gives each client to be sent what is queued for it:
/// the reply to the `core.shutdown` or `core.suspendAll` that stopped it.
pub(crate) const FLUSH_ON_STOP: Duration = Duration::from_secs(1);

/// The Tauri webview, and the dev server in development. No `Origin` at all is
/// a client that is not a browser (§3).
const ORIGINS: [&str; 4] = [
	"tauri://localhost",
	"http://tauri.localhost",
	"https://tauri.localhost",
	"http://localhost:1420",
];

pub(crate) struct Client {
	/// An app or a renderer shows terminals: while one is connected the tray hides.
	pub(crate) client_type: ClientType,
	tx: mpsc::UnboundedSender<Message>,
	queued: AtomicUsize,
	closed: AtomicBool,
	dropped: Notify,
	slots: Mutex<Slots>,
	/// Caught up rather than closed when it falls behind (ADR-0147).
	catch_up: bool,
	/// Some slot is behind: the writer wakes the catch-up once the queue drains.
	lagging: AtomicBool,
	catch_up_due: Notify,
	/// A paired phone (F52): its own dispatcher, its own events.
	pub(crate) phone: Option<Arc<super::phone::Session>>,
}

#[derive(Default)]
struct Slots {
	/// The last slot handed out; slots are never reused on one connection.
	last: u16,
	by_slot: HashMap<u16, TerminalId>,
	by_terminal: HashMap<TerminalId, u16>,
	visible: HashSet<TerminalId>,
	/// Slots whose live output stopped until a fresh snapshot (ADR-0147).
	behind: HashSet<u16>,
	/// Slots that were behind when their terminal left the map: their last
	/// screen comes with the exit.
	ended: HashSet<u16>,
}

impl Client {
	/// The desktop: the Tauri process (`app`) or a window (`renderer`), as
	/// against the CLI and the agents that script it (ADR-0143).
	pub(crate) fn is_desktop(&self) -> bool {
		matches!(self.client_type, ClientType::App | ClientType::Renderer)
	}

	pub(crate) fn new(
		client_type: ClientType,
		tx: mpsc::UnboundedSender<Message>,
		phone: Option<Arc<super::phone::Session>>,
	) -> Client {
		Client {
			client_type,
			tx,
			queued: AtomicUsize::new(0),
			closed: AtomicBool::new(false),
			dropped: Notify::new(),
			slots: Mutex::default(),
			catch_up: false,
			lagging: AtomicBool::new(false),
			catch_up_due: Notify::new(),
			phone,
		}
	}

	pub(crate) fn caught_up_when_behind(mut self) -> Client {
		self.catch_up = true;
		self
	}

	/// Bytes taken off the queue by the writer.
	pub(crate) fn sent(&self, len: usize) {
		let left = self.queued.fetch_sub(len, Ordering::Relaxed).saturating_sub(len);
		if left < CAUGHT_UP_AT && self.lagging.load(Ordering::Relaxed) {
			self.catch_up_due.notify_one();
		}
	}

	/// A terminal's live output, if this client reads it. Called under the
	/// terminal's screen lock, as [`Client::catch_up`]'s snapshot is, so a slot
	/// marked behind here is never caught up with a screen older than the bytes
	/// dropped.
	pub(crate) fn output(&self, terminal_id: &str, bytes: &[u8]) {
		let slot = {
			let mut slots = self.slots.lock();
			let Some(&slot) = slots.by_terminal.get(terminal_id) else { return };
			if self.catch_up {
				if slots.behind.contains(&slot) {
					return;
				}
				if self.queued.load(Ordering::Relaxed) > CATCH_UP_AT {
					slots.behind.insert(slot);
					self.lagging.store(true, Ordering::Relaxed);
					return;
				}
			}
			slot
		};
		self.send(Message::Binary(frame::encode(Op::Output, slot, bytes).into()));
	}

	/// Sends each slot behind a fresh snapshot once the queue drains; never
	/// returns. A client that is never behind never wakes.
	pub(crate) async fn catch_up(&self, terminals: &TerminalManager) {
		loop {
			self.catch_up_due.notified().await;
			let behind: Vec<(u16, TerminalId)> = {
				let slots = self.slots.lock();
				slots
					.behind
					.iter()
					.filter_map(|slot| slots.by_slot.get(slot).map(|id| (*slot, id.clone())))
					.collect()
			};
			for (slot, id) in behind {
				if self.queued.load(Ordering::Relaxed) >= CAUGHT_UP_AT {
					break;
				}
				let done = terminals.attach_with_snapshot(&id, |bytes| {
					{
						let mut slots = self.slots.lock();
						if slots.by_slot.get(&slot) != Some(&id) || !slots.behind.remove(&slot) {
							return Ok(());
						}
					}
					self.snapshot(slot, &bytes);
					Ok(())
				});
				if done.is_err() {
					// Gone from the map: its exit brings the last screen.
					let mut slots = self.slots.lock();
					if slots.behind.remove(&slot) {
						slots.ended.insert(slot);
					}
				}
			}
			let mut slots = self.slots.lock();
			let Slots { behind, by_slot, .. } = &mut *slots;
			behind.retain(|slot| by_slot.contains_key(slot));
			if behind.is_empty() {
				self.lagging.store(false, Ordering::Relaxed);
			} else if self.queued.load(Ordering::Relaxed) < CAUGHT_UP_AT {
				// Still behind with room: go round again.
				self.catch_up_due.notify_one();
			}
		}
	}

	/// The slot that needs `terminal_id`'s last screen as it exits, because it
	/// fell behind; it is caught up from then on.
	pub(crate) fn ended(&self, terminal_id: &str) -> Option<u16> {
		let mut slots = self.slots.lock();
		let slot = *slots.by_terminal.get(terminal_id)?;
		let behind = slots.behind.remove(&slot);
		(slots.ended.remove(&slot) || behind).then_some(slot)
	}

	/// A slot's screen as `SnapshotBegin`, `SnapshotData`..., `SnapshotEnd`.
	pub(crate) fn snapshot(&self, slot: u16, bytes: &[u8]) {
		let send = |op, payload: &[u8]| {
			self.send(Message::Binary(frame::encode(op, slot, payload).into()));
		};
		send(Op::SnapshotBegin, &[]);
		for chunk in bytes.chunks(frame::SNAPSHOT_CHUNK) {
			send(Op::SnapshotData, chunk);
		}
		send(Op::SnapshotEnd, &[]);
	}

	/// Resolves once the client fell too far behind.
	pub(crate) async fn dropped(&self) {
		self.dropped.notified().await
	}

	/// Queue a frame. Never blocks: past [`MAX_QUEUED`] the client is dropped.
	pub(crate) fn send(&self, msg: Message) {
		if self.closed.load(Ordering::Relaxed) {
			return;
		}
		let len = msg.len();
		if self.queued.fetch_add(len, Ordering::Relaxed) + len > MAX_QUEUED {
			warn!("a client fell 8 MiB behind; closing it");
			self.closed.store(true, Ordering::Relaxed);
			self.dropped.notify_one();
			return;
		}
		let _ = self.tx.send(msg);
	}

	pub(crate) fn reply(&self, msg: &ServerMsg) {
		match serde_json::to_string(msg) {
			Ok(text) => self.send(Message::Text(text.into())),
			Err(error) => warn!(%error, "could not encode a reply"),
		}
	}

	pub(crate) fn slot_of(&self, terminal_id: &str) -> Option<u16> {
		self.slots.lock().by_terminal.get(terminal_id).copied()
	}

	/// The slot this connection reads `terminal_id` on; the same one if it is
	/// already attached.
	pub(crate) fn attach(&self, terminal_id: &str) -> AppResult<u16> {
		let mut slots = self.slots.lock();
		if let Some(slot) = slots.by_terminal.get(terminal_id) {
			return Ok(*slot);
		}
		let slot = slots
			.last
			.checked_add(1)
			.ok_or_else(|| AppError::InvalidInput("this connection has used every slot".into()))?;
		slots.last = slot;
		slots.by_slot.insert(slot, terminal_id.to_string());
		slots.by_terminal.insert(terminal_id.to_string(), slot);
		Ok(slot)
	}

	pub(crate) fn detach(&self, slot: u16) {
		let mut slots = self.slots.lock();
		if let Some(id) = slots.by_slot.remove(&slot) {
			slots.by_terminal.remove(&id);
		}
		slots.behind.remove(&slot);
		slots.ended.remove(&slot);
	}

	pub(crate) fn terminal(&self, slot: u16) -> Option<TerminalId> {
		self.slots.lock().by_slot.get(&slot).cloned()
	}

	pub(crate) fn forget_visible(&self, shared: &Shared) {
		for terminal_id in std::mem::take(&mut self.slots.lock().visible) {
			shared.core.ui.hide(&terminal_id);
		}
	}

	pub(crate) fn set_visible(&self, ui: &UiState, terminal_id: &str, visible: bool) {
		let mut slots = self.slots.lock();
		if visible && slots.visible.insert(terminal_id.to_string()) {
			ui.show(terminal_id);
		} else if !visible && slots.visible.remove(terminal_id) {
			ui.hide(terminal_id);
		}
	}
}

// `clippy::result_large_err`: the handshake callback's signature is
// tungstenite's, as in `services::ide::server`.
#[allow(clippy::result_large_err)]
fn check_origin(req: &Request, res: Response) -> Result<Response, ErrorResponse> {
	match req.headers().get(ORIGIN).map(|v| v.to_str()) {
		None => Ok(res),
		Some(Ok(origin)) if ORIGINS.contains(&origin) => Ok(res),
		_ => {
			warn!("rejected a connection from a foreign origin");
			let mut err = ErrorResponse::new(None);
			*err.status_mut() = StatusCode::FORBIDDEN;
			Err(err)
		}
	}
}

pub(crate) async fn serve(stream: TcpStream, shared: Arc<Shared>) {
	let ws = match tokio::time::timeout(SILENCE, accept_hdr_async(stream, check_origin)).await {
		Ok(Ok(ws)) => ws,
		Ok(Err(error)) => return debug!(%error, "handshake failed"),
		Err(_) => return debug!("handshake never finished"),
	};
	let (mut sink, mut stream) = ws.split();

	// The first frame is a `hello` with the secret, or the connection ends.
	let Ok(Some(Ok(Message::Text(text)))) = tokio::time::timeout(SILENCE, stream.next()).await
	else {
		return debug!("a client sent no hello");
	};
	let Ok(ClientMsg::Hello { secret, client_type, protocol_version, capabilities, .. }) =
		serde_json::from_str::<ClientMsg>(&text)
	else {
		return warn!("a client's first frame was not a hello");
	};
	if !tokens_match(&secret, &shared.secret) {
		return warn!("rejected a client with a wrong secret");
	}
	// After the secret, so a stranger learns nothing. The close says why: a
	// remote core can lag or lead the app by a version (ADR-0131).
	if protocol_version != PROTOCOL_VERSION {
		warn!(protocol_version, "rejected a client speaking another protocol");
		let reason =
			format!("this core speaks protocol {PROTOCOL_VERSION}, not {protocol_version}");
		let frame = CloseFrame { code: CloseCode::Protocol, reason: reason.into() };
		let _ = sink.send(Message::Close(Some(frame))).await;
		return;
	}
	let info = ServerMsg::ServerInfo {
		host_id: shared.host_id.clone(),
		version: env!("CARGO_PKG_VERSION").into(),
		protocol_version: PROTOCOL_VERSION,
		features: if shared.service { vec!["service".into()] } else { vec![] },
	};
	let Ok(info) = serde_json::to_string(&info) else { return };
	let (tx, mut rx) = mpsc::unbounded_channel();
	let mut client = Client::new(client_type, tx, None);
	if capabilities.iter().any(|c| c == "catchUp") {
		client = client.caught_up_when_behind();
	}
	let client = Arc::new(client);
	// Joined before `server_info`: a core already shutting down answers nothing,
	// so no client is told it has terminals that are about to die.
	let Some(id) = shared.joined(client.clone()) else {
		return debug!("refused a client: the core is shutting down");
	};
	debug!(client_type = ?client.client_type, "a client joined");
	if sink.send(Message::Text(info.into())).await.is_err() {
		return shared.left(id);
	}
	let (mut stop, mut stopped) = (shared.stop.subscribe(), shared.stop.subscribe());

	// A stop closes the queue rather than cancelling this loop: what was queued
	// before it (the reply to the request that stopped the core) is still sent,
	// and a message taken off the queue is never dropped mid-send.
	let write = async {
		let mut closing = false;
		loop {
			let msg = tokio::select! {
				msg = rx.recv() => msg,
				_ = stop.wait_for(|stopped| *stopped), if !closing => {
					rx.close();
					closing = true;
					continue;
				}
			};
			let Some(msg) = msg else { break };
			let len = msg.len();
			if sink.send(msg).await.is_err() {
				break;
			}
			client.sent(len);
		}
	};
	let read = async {
		loop {
			let msg = match tokio::time::timeout(SILENCE, stream.next()).await {
				Ok(Some(Ok(msg))) => msg,
				Ok(Some(Err(error))) => break debug!(%error, "client connection failed"),
				Ok(None) => break,
				Err(_) => break debug!("client silent for two ping windows; closing"),
			};
			match msg {
				Message::Text(text) => on_text(&shared, &client, &text),
				Message::Binary(bytes) => on_binary(&shared, &client, &bytes),
				Message::Close(_) => break,
				// tungstenite answers pings itself.
				_ => {}
			}
		}
	};
	// A client too slow to take the rest gets `FLUSH_ON_STOP`, no more.
	let flush_cap = async {
		let _ = stopped.wait_for(|stopped| *stopped).await;
		tokio::time::sleep(FLUSH_ON_STOP).await;
		debug!("a stopping core gave up flushing a client");
	};
	tokio::select! {
		_ = write => {}
		_ = read => {}
		_ = client.dropped.notified() => {}
		_ = client.catch_up(&shared.core.terminals) => {}
		_ = flush_cap => {}
	}

	client.forget_visible(&shared);
	shared.left(id);
}

fn on_text(shared: &Arc<Shared>, client: &Arc<Client>, text: &str) {
	// The frame itself is never logged: a hello or a vault unlock carries a secret.
	match serde_json::from_str::<ClientMsg>(text) {
		Ok(ClientMsg::Ping) => client.reply(&ServerMsg::Pong),
		Ok(ClientMsg::Request { request_id, method, params }) => {
			let (shared, client) = (shared.clone(), client.clone());
			// Its own task: a spawn takes a while and the keys typed meanwhile
			// must not wait behind it.
			tokio::spawn(async move {
				let stops = matches!(method.as_str(), "core.shutdown" | "core.suspendAll");
				let reply = match shared.rpc(&client, &method, params).await {
					Ok(result) => ServerMsg::Response { request_id, result },
					Err(error) => ServerMsg::RpcError { request_id, error },
				};
				let answered = matches!(reply, ServerMsg::Response { .. });
				client.reply(&reply);
				// After the reply is queued, so the stop closes the queue behind it.
				if stops && answered {
					shared.shutdown();
				}
			});
		}
		Ok(ClientMsg::Hello { .. }) => debug!("ignored a second hello"),
		Err(error) => debug!(%error, "ignored a frame that is not a client message"),
	}
}

fn on_binary(shared: &Shared, client: &Client, bytes: &[u8]) {
	let (op, slot, payload) = match frame::decode(bytes) {
		Ok(decoded) => decoded,
		Err(error) => return debug!(%error, "ignored a bad binary frame"),
	};
	let Some(id) = client.terminal(slot) else {
		return debug!(slot, "frame for a slot not attached");
	};
	let terminals = &shared.core.terminals;
	let result = match op {
		Op::Input => terminals.write(&id, payload),
		Op::Resize => {
			let cols = u16::from_be_bytes([payload[0], payload[1]]);
			let rows = u16::from_be_bytes([payload[2], payload[3]]);
			terminals.resize(&id, cols, rows)
		}
		Op::Output | Op::SnapshotBegin | Op::SnapshotData | Op::SnapshotEnd => {
			return debug!(?op, "ignored a core-to-client frame from a client")
		}
	};
	if let Err(error) = result {
		debug!(%error, "terminal frame not applied");
	}
}

#[cfg(test)]
mod catch_up_tests {
	use futures_util::FutureExt;

	use super::*;

	fn client(catch_up: bool) -> (Client, mpsc::UnboundedReceiver<Message>) {
		let (tx, rx) = mpsc::unbounded_channel();
		let c = Client::new(ClientType::Cli, tx, None);
		(if catch_up { c.caught_up_when_behind() } else { c }, rx)
	}

	fn drained(rx: &mut mpsc::UnboundedReceiver<Message>) -> Vec<Message> {
		std::iter::from_fn(|| rx.try_recv().ok()).collect()
	}

	#[test]
	fn past_the_mark_output_stops_until_a_drain_or_an_exit_catches_the_slot_up() {
		let (c, mut rx) = client(true);
		let slot = c.attach("t").unwrap();
		let filler = CATCH_UP_AT + 1;
		c.send(Message::Binary(vec![0; filler].into()));
		c.output("t", b"lost");
		c.output("t", b"lost too");
		assert_eq!(drained(&mut rx).len(), 1, "only the filler was queued");
		assert!(c.slots.lock().behind.contains(&slot));
		assert!(c.catch_up_due.notified().now_or_never().is_none(), "not drained yet");
		c.sent(filler);
		assert!(c.catch_up_due.notified().now_or_never().is_some(), "the drain wakes it");
		// The terminal exits before the catch-up ran: its last screen goes then.
		assert_eq!(c.ended("t"), Some(slot));
		assert_eq!(c.ended("t"), None, "once");
		c.output("t", b"live");
		let out = drained(&mut rx);
		assert_eq!(out.len(), 1);
		assert_eq!(
			frame::decode(&out[0].clone().into_data()).unwrap(),
			(Op::Output, slot, &b"live"[..])
		);
	}

	#[test]
	fn a_client_that_did_not_ask_gets_every_byte_until_the_backstop() {
		let (c, mut rx) = client(false);
		c.attach("t").unwrap();
		c.send(Message::Binary(vec![0; CATCH_UP_AT + 1].into()));
		c.output("t", b"kept");
		assert_eq!(drained(&mut rx).len(), 2);
	}
}
