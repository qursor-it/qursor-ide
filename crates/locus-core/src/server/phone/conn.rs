//! One phone connection (ADR-0140): the Noise NK handshake, the signed first
//! message, then the desktop protocol's JSON messages and terminal frames, each
//! sealed. Nothing a phone sends is read before the handshake and its proof.

use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use locus_wire::codec::{self, Joiner, JSON, MAX_FIRST, MAX_FROM_PHONE};
use locus_wire::noise::{self, MAX_MESSAGE};
use locus_wire::proof::{self, Purpose};
use locus_wire::snow::{self, TransportState};
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::json;
use std::time::Instant;
use tokio::net::TcpStream;
use tokio::sync::{mpsc, oneshot};
use tokio_tungstenite::tungstenite::handshake::server::{ErrorResponse, Request, Response};
use tokio_tungstenite::tungstenite::http::header::ORIGIN;
use tokio_tungstenite::tungstenite::http::StatusCode;
use tokio_tungstenite::tungstenite::protocol::frame::{coding::CloseCode, CloseFrame};
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{accept_hdr_async_with_config, WebSocketStream};
use tracing::{debug, warn};

use super::pairing::{Allowed, NotClaimed, Redeem};
use super::{Ident, Session, Shared, PATH};
use crate::error::AppError;
use crate::protocol::frame::{self, Op};
use crate::protocol::messages::{ClientMsg, ClientType, ServerMsg};
use crate::server::client::Client;
use crate::services::event_sink::{CoreEvent, PhoneTyping};
use crate::services::phones::{self, Refusal};
use locus_wire::scopes::Scope;

/// The handshake and the proof must both arrive within this (close 4002).
/// Room for a biometric prompt before the phone signs (F52).
const HANDSHAKE: Duration = Duration::from_secs(20);
/// As the desktop protocol: two ping windows with nothing arriving.
const SILENCE: Duration = Duration::from_secs(20);
/// Connections not signed in yet, at most; more are closed at once.
const MAX_PENDING: usize = 16;
/// What may wait to be written to one phone: bounds pongs to a peer that never
/// reads. A sealed message is at most `MAX_MESSAGE`; the sink waits for room.
const MAX_WRITE_BUFFER: usize = 4 * MAX_MESSAGE;
/// A refusal is sent once, and given no longer than this.
const REFUSE_FOR: Duration = Duration::from_secs(1);

pub(super) const BAD_PROOF: u16 = 4001;
pub(super) const TIMEOUT: u16 = 4002;
pub(super) const GONE: u16 = 4003;
pub(super) const OFFER: u16 = 4004;
/// The desk said no, cancelled the code, or closed the listener.
pub(super) const DENIED: u16 = 4005;
/// Something failed on the host (its key, its database): try again later. Never
/// "pair again", so a passing failure does not unpair a phone.
pub(super) const RETRY: u16 = 4011;

type Sink = SplitSink<WebSocketStream<TcpStream>, Message>;
type Stream = SplitStream<WebSocketStream<TcpStream>>;

/// The phone's first sealed message.
#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase", rename_all_fields = "camelCase")]
enum First {
	Auth {
		device_id: String,
		sig: String,
	},
	Redeem {
		ticket: String,
		device_name: String,
		conn_key: String,
		use_key: String,
		sig_conn: String,
		sig_use: String,
	},
}

/// A signed-in phone, or one that waits for the desk's Allow.
enum SignedIn {
	Device(Transport, Arc<Session>, phones::Device),
	Claimed(Transport, oneshot::Receiver<Option<Allowed>>, Instant, String),
}

/// A sign-in and the handshake hash its proofs bound, which a lease binds too.
type Signed = (SignedIn, Vec<u8>);

/// Not a browser (no `Origin`), and only on the protocol's path.
#[allow(clippy::result_large_err)] // tungstenite's callback signature, as in `client.rs`.
fn check(req: &Request, res: Response) -> Result<Response, ErrorResponse> {
	let status = if req.headers().contains_key(ORIGIN) {
		StatusCode::FORBIDDEN
	} else if req.uri().path() != PATH {
		StatusCode::NOT_FOUND
	} else {
		return Ok(res);
	};
	let mut err = ErrorResponse::new(None);
	*err.status_mut() = status;
	Err(err)
}

/// Counts a connection as pending until it signs in or ends.
struct Pending(Arc<std::sync::atomic::AtomicUsize>);

impl Drop for Pending {
	fn drop(&mut self) {
		self.0.fetch_sub(1, Ordering::SeqCst);
	}
}

pub(super) async fn serve(stream: TcpStream, shared: Arc<Shared>) {
	let counter = shared.phone.pending.clone();
	if counter.fetch_add(1, Ordering::SeqCst) >= MAX_PENDING {
		counter.fetch_sub(1, Ordering::SeqCst);
		return debug!("too many phone handshakes at once; closed one");
	}
	let pending = Pending(counter);
	let mut config = WebSocketConfig::default();
	config.max_message_size = Some(MAX_MESSAGE);
	config.max_frame_size = Some(MAX_MESSAGE);
	config.max_write_buffer_size = MAX_WRITE_BUFFER;
	let Ok(Ok(ws)) =
		tokio::time::timeout(HANDSHAKE, accept_hdr_async_with_config(stream, check, Some(config)))
			.await
	else {
		return debug!("phone websocket handshake failed");
	};
	let (mut sink, mut stream) = ws.split();
	let signed_in = tokio::time::timeout(HANDSHAKE, sign_in(&shared, &mut sink, &mut stream)).await;
	drop(pending);
	let (transport, session, device, hash) = match signed_in {
		Ok(Ok((SignedIn::Device(t, session, device), hash))) => (t, session, device, hash),
		Ok(Ok((SignedIn::Claimed(t, decision, until, offer_id), hash))) => {
			match wait_for_desk(&shared, &mut stream, decision, until, &offer_id).await {
				Some((device, session)) => (t, session, device, hash),
				None => return refuse(&mut sink, Some(t), DENIED).await,
			}
		}
		Ok(Err((code, transport))) => return refuse(&mut sink, transport, code).await,
		Err(_) => return refuse(&mut sink, None, TIMEOUT).await,
	};
	session.bind(Ident { hash, use_key: device.use_key.clone(), name: device.name.clone() });
	run(shared, sink, stream, transport, session, device).await;
}

/// Boxed: a Noise transport is large, and it rides in `sign_in`'s error.
type Transport = Box<Mutex<TransportState>>;

type Refused = (u16, Option<Transport>);

/// The Noise handshake, then the proof. On refusal, the transport if one exists,
/// so the reason can be sent sealed.
async fn sign_in(
	shared: &Arc<Shared>,
	sink: &mut Sink,
	stream: &mut Stream,
) -> Result<Signed, Refused> {
	let (private, _) = shared.phone.key().map_err(|_| (RETRY, None))?;
	let mut hs = noise::responder(&shared.host_id, &private).map_err(|_| (BAD_PROOF, None))?;
	let mut buf = vec![0u8; MAX_MESSAGE];
	let first = next_binary(stream).await.ok_or((BAD_PROOF, None))?;
	// Both handshake payloads are empty (locus_wire::noise): a first payload
	// could be replayed.
	match hs.read_message(&first, &mut buf) {
		Ok(0) => {}
		_ => return Err((BAD_PROOF, None)),
	}
	let n = hs.write_message(&[], &mut buf).map_err(|_| (BAD_PROOF, None))?;
	sink.send(Message::Binary(buf[..n].to_vec().into())).await.map_err(|_| (BAD_PROOF, None))?;
	let hash = hs.get_handshake_hash().to_vec();
	let transport = Box::new(Mutex::new(hs.into_transport_mode().map_err(|_| (BAD_PROOF, None))?));
	let mut joiner = Joiner::new(MAX_FIRST);
	let msg = loop {
		let Some(sealed) = next_binary(stream).await else {
			return Err((BAD_PROOF, Some(transport)));
		};
		match open(&transport, &mut joiner, &sealed) {
			Ok(Some(m)) => break m,
			Ok(None) => continue,
			Err(()) => return Err((BAD_PROOF, Some(transport))),
		}
	};
	let first: Option<First> = msg
		.split_first()
		.filter(|(b, _)| **b == JSON)
		.and_then(|(_, j)| serde_json::from_slice(j).ok());
	let (device_id, sig) = match first {
		Some(First::Auth { device_id, sig }) => (device_id, sig),
		Some(First::Redeem { ticket, device_name, conn_key, use_key, sig_conn, sig_use }) => {
			let bytes = |s: &str| B64.decode(s).unwrap_or_default();
			let (Some(conn_key), Some(use_key)) =
				(proof::normalise(&bytes(&conn_key)), proof::normalise(&bytes(&use_key)))
			else {
				return Err((BAD_PROOF, Some(transport)));
			};
			if !proof::verify(&conn_key, Purpose::Redeem, &hash, &[], &bytes(&sig_conn))
				|| !proof::verify(&use_key, Purpose::RegisterUse, &hash, &[], &bytes(&sig_use))
			{
				return Err((BAD_PROOF, Some(transport)));
			}
			let Ok(ticket) = <[u8; 32]>::try_from(bytes(&ticket)) else {
				return Err((OFFER, Some(transport)));
			};
			let redeem = Redeem { ticket, name: device_name, conn_key, use_key };
			return match shared.phone.claim(redeem) {
				Ok((decision, until, offer_id)) => {
					Ok((SignedIn::Claimed(transport, decision, until, offer_id), hash))
				}
				Err(NotClaimed::Offer) => Err((OFFER, Some(transport))),
				Err(NotClaimed::Name) => Err((BAD_PROOF, Some(transport))),
			};
		}
		None => return Err((BAD_PROOF, Some(transport))),
	};
	let db = shared.core.db.clone();
	let now = chrono::Utc::now().timestamp();
	let id = device_id.clone();
	let known = match super::blocking(move || db.read(|c| phones::get(c, &id))).await {
		Ok(known) => known,
		Err(_) => return Err((RETRY, Some(transport))),
	};
	// An unknown id fails the proof like a wrong key, so the codes do not tell
	// a stranger which ids exist; only a device's own key learns "pair again".
	let sig = B64.decode(sig).unwrap_or_default();
	let key = known.as_ref().map_or(&[][..], |d| &d.conn_key[..]);
	if !proof::verify(key, Purpose::Auth, &hash, &[], &sig) {
		return Err((BAD_PROOF, Some(transport)));
	}
	// Registered before `admit`: a revoke landing after it kicks this session.
	let session = shared.phone.register(&device_id);
	let db = shared.core.db.clone();
	let admitted = super::blocking(move || db.with(|c| phones::admit(c, &device_id, now))).await;
	let device = match admitted {
		Ok(Ok(d)) => d,
		Ok(Err(Refusal::Unknown | Refusal::Revoked | Refusal::Expired)) => {
			return Err((GONE, Some(transport)))
		}
		Err(_) => return Err((RETRY, Some(transport))),
	};
	Ok((SignedIn::Device(transport, session, device), hash))
}

/// The desk's decision, until the offer expires. A phone that leaves, or sends
/// anything, while it waits spends the offer.
async fn wait_for_desk(
	shared: &Arc<Shared>,
	stream: &mut Stream,
	decision: oneshot::Receiver<Option<Allowed>>,
	until: Instant,
	offer_id: &str,
) -> Option<Allowed> {
	let outcome = tokio::select! {
		d = decision => d.ok().flatten(),
		_ = next_binary(stream) => None,
		_ = tokio::time::sleep_until(until.into()) => None,
	};
	if outcome.is_none() {
		shared.phone.withdraw(offer_id);
	}
	outcome
}

async fn next_binary(stream: &mut Stream) -> Option<Vec<u8>> {
	loop {
		match stream.next().await? {
			Ok(Message::Binary(b)) => return Some(b.to_vec()),
			Ok(Message::Ping(_) | Message::Pong(_)) => continue,
			_ => return None,
		}
	}
}

/// Decrypts one Noise message and joins it; `Err` closes the connection.
fn open(
	transport: &Mutex<TransportState>,
	joiner: &mut Joiner,
	sealed: &[u8],
) -> Result<Option<Vec<u8>>, ()> {
	let mut piece = vec![0u8; sealed.len()];
	let n = transport.lock().read_message(sealed, &mut piece).map_err(|_| ())?;
	joiner.push(&piece[..n]).map_err(|_| ())
}

/// One logical message, sealed piece by piece.
fn seal(transport: &Mutex<TransportState>, message: &[u8]) -> Result<Vec<Message>, snow::Error> {
	let mut out = Vec::new();
	let mut t = transport.lock();
	for piece in codec::split(message) {
		let mut buf = vec![0u8; piece.len() + 16];
		let n = t.write_message(&piece, &mut buf)?;
		buf.truncate(n);
		out.push(Message::Binary(buf.into()));
	}
	Ok(out)
}

async fn refuse(sink: &mut Sink, transport: Option<Transport>, code: u16) {
	debug!(code, "refused a phone");
	if let Some(t) = transport {
		let reason = json!({ "type": "authError", "code": code }).to_string();
		if let Ok(messages) = seal(&t, &codec::json(&reason)) {
			for m in messages {
				if tokio::time::timeout(REFUSE_FOR, sink.send(m)).await.is_err() {
					return;
				}
			}
		}
	}
	let frame = CloseFrame { code: CloseCode::from(code), reason: "".into() };
	let _ = tokio::time::timeout(REFUSE_FOR, sink.send(Message::Close(Some(frame)))).await;
}

async fn run(
	shared: Arc<Shared>,
	mut sink: Sink,
	mut stream: Stream,
	transport: Transport,
	session: Arc<Session>,
	device: phones::Device,
) {
	// The device's scopes under the host's cap, fixed for this connection.
	let db = shared.core.db.clone();
	let cap = match super::super::blocking(move || db.read(phones::cap)).await {
		Ok(cap) => cap,
		Err(_) => return,
	};
	session.set_scopes(device.scopes.capped(cap));
	let (tx, mut rx) = mpsc::unbounded_channel();
	// A phone on a slow network is caught up, never closed for it (ADR-0147).
	let client =
		Arc::new(Client::new(ClientType::Cli, tx, Some(session.clone())).caught_up_when_behind());
	// Queued before joining, so no event can reach the phone ahead of it.
	let ready = json!({ "type": "ready", "hostId": shared.host_id, "version": env!("CARGO_PKG_VERSION"), "device": device });
	client.send(Message::Text(ready.to_string().into()));
	let Some(id) = shared.joined(client.clone()) else { return };
	// Paired with `lease_left` below: nothing between returns early.
	shared.phone.lease_back(&device.id);
	let mut stop = shared.stop.subscribe();
	let write = async {
		while let Some(msg) = rx.recv().await {
			let len = msg.len();
			let plain = match msg {
				Message::Text(t) => codec::json(&t),
				Message::Binary(b) => b.to_vec(),
				_ => {
					client.sent(len);
					continue;
				}
			};
			let Ok(sealed) = seal(&transport, &plain) else { break };
			for m in sealed {
				if sink.send(m).await.is_err() {
					return;
				}
			}
			client.sent(len);
		}
	};
	let read = async {
		let mut joiner = Joiner::new(MAX_FROM_PHONE);
		loop {
			let msg = match tokio::time::timeout(SILENCE, stream.next()).await {
				Ok(Some(Ok(Message::Binary(b)))) => b,
				Ok(Some(Ok(Message::Ping(_) | Message::Pong(_)))) => continue,
				Ok(_) => break,
				Err(_) => break debug!("phone silent for two ping windows; closing"),
			};
			let message = match open(&transport, &mut joiner, &msg) {
				Ok(Some(m)) => m,
				Ok(None) => continue,
				Err(()) => break warn!("a phone sent a message that does not open; closing"),
			};
			on_message(&shared, &client, &message);
		}
	};
	tokio::select! {
		_ = write => {}
		_ = read => {}
		_ = client.dropped() => {}
		_ = client.catch_up(&shared.core.terminals) => {}
		_ = session.kicked() => {}
		_ = stop.wait_for(|s| *s) => {}
	}
	client.forget_visible(&shared);
	shared.left(id);
	shared.phone.lease_left(&session.device_id);
}

/// The most a phone may type in one frame: a paste over it is refused on the
/// phone (F52), and dropped here.
const MAX_INPUT: usize = 64 * 1024;

/// A terminal frame from a phone (ADR-0145): input only, under the device's
/// lease, into a terminal this connection attached; the desktop sets the size.
/// Dropped otherwise, never audited, so no keystroke is logged anywhere.
fn on_frame(shared: &Arc<Shared>, client: &Arc<Client>, bytes: &[u8]) {
	let Some(session) = client.phone.as_ref() else { return };
	let (op, slot, payload) = match frame::decode(bytes) {
		Ok(decoded) => decoded,
		Err(error) => return debug!(%error, "ignored a bad frame from a phone"),
	};
	if op != Op::Input {
		return debug!(?op, "ignored a frame other than input from a phone");
	}
	if payload.len() > MAX_INPUT {
		return debug!(len = payload.len(), "ignored a phone's input over 64 KiB");
	}
	// First, so a phone typing without a lease is told at that pace at most.
	if !session.input.lock().take(Instant::now()) {
		return debug!("a phone types faster than its input limit; dropped a frame");
	}
	let Some(id) = client.terminal(slot) else {
		return debug!(slot, "a phone's input for a slot not attached");
	};
	// Last before the write: only an accepted frame extends the lease.
	if !session.scopes().has(Scope::Input) || !shared.phone.may_type(&session.device_id) {
		return client.reply(&ServerMsg::Event(CoreEvent::LeaseEnded {}));
	}
	if let Err(error) = shared.core.terminals.write(&id, payload) {
		return debug!(%error, "a phone's input not written");
	}
	if session.typing_due(&id, Instant::now()) {
		shared.tell_apps(CoreEvent::PhoneTyping(PhoneTyping {
			device_id: session.device_id.clone(),
			device_name: session.name().to_string(),
			terminal_id: id,
		}));
	}
}

fn on_message(shared: &Arc<Shared>, client: &Arc<Client>, message: &[u8]) {
	let Some((&first, rest)) = message.split_first() else { return };
	if first != JSON {
		return on_frame(shared, client, message);
	}
	match serde_json::from_slice::<ClientMsg>(rest) {
		Ok(ClientMsg::Ping) => client.reply(&ServerMsg::Pong),
		Ok(ClientMsg::Request { request_id, method, params }) => {
			let Some(session) = client.phone.clone() else { return };
			// Before a task exists, so a flood costs neither tasks nor database
			// writes: one audit row per run of refusals (ADR-0139 §7).
			let slot = match session.admit() {
				Ok(slot) => slot,
				Err(first) => {
					let error =
						AppError::Conflict("too many requests from this phone; slow down".into());
					client.reply(&ServerMsg::RpcError { request_id, error });
					if first {
						let shared = shared.clone();
						tokio::spawn(async move {
							shared
								.phone_audit_row(&session.device_id, &method, "denied:rate".into())
								.await;
						});
					}
					return;
				}
			};
			let (shared, client) = (shared.clone(), client.clone());
			tokio::spawn(async move {
				let reply = match shared.phone_rpc(&client, &method, params).await {
					Ok(result) => ServerMsg::Response { request_id, result },
					Err(error) => ServerMsg::RpcError { request_id, error },
				};
				client.reply(&reply);
				drop(slot);
			});
		}
		Ok(ClientMsg::Hello { .. }) | Err(_) => debug!("ignored a phone message"),
	}
}
