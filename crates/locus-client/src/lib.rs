//! The phone's side of Locus (F52, ADR-0140): open a host's listener, run the
//! Noise NK handshake, sign in or redeem a pairing code, then carry the desktop
//! protocol's messages inside the session. One connection per call: reconnects
//! and backoff belong to the WebView's client, which already has them.

use std::sync::Arc;
use std::time::Duration;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use futures_util::stream::{SplitSink, SplitStream};
use futures_util::{SinkExt, StreamExt};
use locus_wire::codec::{self, Joiner, JSON, MAX_FIRST, MAX_FROM_PHONE, MAX_NAME};
use locus_wire::noise::{self, MAX_MESSAGE};
use locus_wire::offer::Offer;
use locus_wire::proof::{self, Purpose};
use locus_wire::snow::TransportState;
use serde_json::{json, Value};
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::sync::{mpsc, Mutex};
use tokio::time::MissedTickBehavior;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

pub use locus_wire;

/// The host stops a connection after 20 s of silence; a ping well inside it.
const PING_EVERY: Duration = Duration::from_secs(15);
/// The host answers every ping; two windows with nothing means it is gone.
const SILENCE: Duration = Duration::from_secs(2 * PING_EVERY.as_secs());
/// The host's handshake limit is 20 s; a little more, so its 4002 arrives.
const HANDSHAKE: Duration = Duration::from_secs(25);
/// The desk has 10 minutes to allow a pairing.
const WAIT_FOR_DESK: Duration = Duration::from_secs(11 * 60);
/// The host's own limit for one message to the phone is larger than one frame;
/// a joined message past this is not the host's.
const MAX_FROM_HOST: usize = 8 << 20;

/// What the device signs with: a software key in development, the Android
/// Keystore behind a biometric later (ADR-0141 §2). `sign` gets the whole
/// proof message and answers a P-256 ECDSA signature over its SHA-256, `r‖s`.
#[async_trait::async_trait]
pub trait Signer: Send + Sync {
	/// SEC1 public key, uncompressed or compressed.
	fn public_sec1(&self) -> Vec<u8>;
	async fn sign(&self, message: &[u8]) -> Result<[u8; 64], String>;
}

/// A software key: for tests and development builds only.
pub struct SoftSigner(pub locus_wire::p256::ecdsa::SigningKey);

#[async_trait::async_trait]
impl Signer for SoftSigner {
	fn public_sec1(&self) -> Vec<u8> {
		proof::public_sec1(&self.0)
	}

	async fn sign(&self, message: &[u8]) -> Result<[u8; 64], String> {
		use locus_wire::p256::ecdsa::{signature::Signer as _, Signature};
		let sig: Signature = self.0.sign(message);
		Ok(sig.to_bytes().into())
	}
}

/// What the phone keeps for a paired host.
#[derive(Debug, Clone)]
pub struct Paired {
	pub host_id: String,
	pub host_key: [u8; 32],
	pub endpoints: Vec<String>,
	pub device_id: String,
}

/// The host's refusals, by close code (F52).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Refused {
	BadProof,
	Timeout,
	PairAgain,
	OfferInvalid,
	Denied,
	Retry,
	Other(u16),
}

impl Refused {
	fn from_code(code: u16) -> Refused {
		match code {
			4001 => Refused::BadProof,
			4002 => Refused::Timeout,
			4003 => Refused::PairAgain,
			4004 => Refused::OfferInvalid,
			4005 => Refused::Denied,
			4011 => Refused::Retry,
			other => Refused::Other(other),
		}
	}
}

#[derive(Debug, thiserror::Error)]
pub enum Error {
	#[error("the host refused: {0:?}")]
	Refused(Refused),
	#[error("could not reach the host: {0}")]
	Unreachable(String),
	#[error("the host did not answer in time")]
	TimedOut,
	#[error("not the protocol: {0}")]
	Protocol(String),
	#[error("could not sign: {0}")]
	Sign(String),
	#[error("the host would refuse this {0}")]
	Invalid(&'static str),
}

trait Io: AsyncRead + AsyncWrite + Unpin + Send {}
impl<T: AsyncRead + AsyncWrite + Unpin + Send> Io for T {}
type Ws = WebSocketStream<Box<dyn Io>>;

/// A signed-in session. `recv` gives each whole message, its first byte the
/// type (0 for JSON, else a terminal frame's opcode), as the desktop protocol
/// carries them; `sender` sends one the same way. Dropping it closes the socket.
pub struct Conn {
	tx: Sender,
	rx: mpsc::Receiver<Result<Vec<u8>, Error>>,
	tasks: Vec<tokio::task::JoinHandle<()>>,
	/// The handshake hash every proof on this session binds.
	hash: Vec<u8>,
}

/// What signs this session's proofs after sign-in, apart from the `Conn` that
/// reads it.
#[derive(Clone)]
pub struct Proofs {
	hash: Vec<u8>,
}

impl Proofs {
	/// The proof that opens the input lease (ADR-0145): the per-use key's
	/// signature over the host's nonce, bound to this session, so it is
	/// worthless on any other.
	pub async fn lease(&self, use_key: &dyn Signer, nonce: &[u8]) -> Result<[u8; 64], Error> {
		use_key
			.sign(&proof::message(Purpose::Lease, &self.hash, &[nonce]))
			.await
			.map_err(Error::Sign)
	}

	/// The proof that confirms an action (ADR-0148): the per-use key's
	/// signature over the host's nonce and the summary the human was shown.
	pub async fn confirm(
		&self,
		use_key: &dyn Signer,
		nonce: &[u8],
		summary: &str,
	) -> Result<[u8; 64], Error> {
		use_key
			.sign(&proof::message(Purpose::Confirm, &self.hash, &[nonce, summary.as_bytes()]))
			.await
			.map_err(Error::Sign)
	}
}

impl Conn {
	pub fn proofs(&self) -> Proofs {
		Proofs { hash: self.hash.clone() }
	}

	pub fn sender(&self) -> Sender {
		self.tx.clone()
	}

	/// The next message; `None` once the connection ended, after an `Err`
	/// saying why when the host said so.
	pub async fn recv(&mut self) -> Option<Result<Vec<u8>, Error>> {
		self.rx.recv().await
	}
}

/// Sends whole messages into a session, each within the host's limit.
#[derive(Clone)]
pub struct Sender(mpsc::Sender<Vec<u8>>);

impl Sender {
	/// Refuses a message the host would close the session for; `Unreachable`
	/// once the session ended.
	pub async fn send(&self, message: Vec<u8>) -> Result<(), Error> {
		if message.len() > MAX_FROM_PHONE {
			return Err(Error::Invalid("message"));
		}
		self.0.send(message).await.map_err(|_| Error::Unreachable("session ended".into()))
	}
}

impl Drop for Conn {
	fn drop(&mut self) {
		for t in &self.tasks {
			t.abort();
		}
	}
}

async fn open(endpoint: &str) -> Result<Ws, Error> {
	let url = url::Url::parse(endpoint).map_err(|e| Error::Unreachable(e.to_string()))?;
	let host = url.host_str().ok_or_else(|| Error::Unreachable("no host".into()))?.to_string();
	let tls = match url.scheme() {
		"ws" => false,
		"wss" => true,
		other => return Err(Error::Unreachable(format!("not ws or wss: {other}"))),
	};
	let port = url.port_or_known_default().unwrap_or(if tls { 443 } else { 80 });
	let bare = host.trim_start_matches('[').trim_end_matches(']').to_string();
	let tcp = tokio::time::timeout(HANDSHAKE, TcpStream::connect((bare.as_str(), port)))
		.await
		.map_err(|_| Error::TimedOut)?
		.map_err(|e| Error::Unreachable(e.to_string()))?;
	let stream: Box<dyn Io> = if tls {
		let roots =
			tokio_rustls::rustls::RootCertStore { roots: webpki_roots::TLS_SERVER_ROOTS.to_vec() };
		let config = tokio_rustls::rustls::ClientConfig::builder_with_provider(Arc::new(
			tokio_rustls::rustls::crypto::ring::default_provider(),
		))
		.with_safe_default_protocol_versions()
		.map_err(|e| Error::Unreachable(e.to_string()))?
		.with_root_certificates(roots)
		.with_no_client_auth();
		let name = tokio_rustls::rustls::pki_types::ServerName::try_from(bare)
			.map_err(|e| Error::Unreachable(e.to_string()))?;
		let tls = tokio_rustls::TlsConnector::from(Arc::new(config))
			.connect(name, tcp)
			.await
			.map_err(|e| Error::Unreachable(e.to_string()))?;
		Box::new(tls)
	} else {
		Box::new(tcp)
	};
	let req = endpoint.into_client_request().map_err(|e| Error::Unreachable(e.to_string()))?;
	let config = WebSocketConfig::default().max_message_size(Some(MAX_MESSAGE + 64));
	let (ws, _) = tokio_tungstenite::client_async_with_config(req, stream, Some(config))
		.await
		.map_err(|e| Error::Unreachable(e.to_string()))?;
	Ok(ws)
}

/// Handshakes on the first endpoint that answers; the transport and the
/// handshake hash every proof is bound to.
async fn handshake(
	host_id: &str,
	host_key: &[u8; 32],
	endpoints: &[String],
) -> Result<(Ws, TransportState, Vec<u8>), Error> {
	let mut last = Error::Unreachable("no endpoint".into());
	for endpoint in endpoints {
		let tried = tokio::time::timeout(HANDSHAKE, handshake_one(host_id, host_key, endpoint))
			.await
			.unwrap_or(Err(Error::TimedOut));
		match tried {
			Ok(done) => return Ok(done),
			// The host answered and said no: another address reaches the same host.
			Err(e @ Error::Refused(_)) => return Err(e),
			Err(e) => last = e,
		}
	}
	Err(last)
}

async fn handshake_one(
	host_id: &str,
	host_key: &[u8; 32],
	endpoint: &str,
) -> Result<(Ws, TransportState, Vec<u8>), Error> {
	let mut ws = open(endpoint).await?;
	let mut hs = noise::initiator(host_id, host_key).map_err(proto)?;
	let mut buf = vec![0u8; MAX_MESSAGE];
	let n = hs.write_message(&[], &mut buf).map_err(proto)?;
	ws.send(Message::Binary(buf[..n].to_vec().into())).await.map_err(unreachable)?;
	let m2 = match ws.next().await {
		Some(Ok(Message::Binary(b))) => b,
		Some(Ok(Message::Close(Some(f)))) if u16::from(f.code) >= 4000 => {
			return Err(Error::Refused(Refused::from_code(f.code.into())))
		}
		_ => return Err(Error::Protocol("no second handshake message".into())),
	};
	// A wrong host key fails here: the host is not who the code said.
	hs.read_message(&m2, &mut buf).map_err(proto)?;
	let hash = hs.get_handshake_hash().to_vec();
	Ok((ws, hs.into_transport_mode().map_err(proto)?, hash))
}

fn proto(e: impl std::fmt::Display) -> Error {
	Error::Protocol(e.to_string())
}

fn unreachable(e: impl std::fmt::Display) -> Error {
	Error::Unreachable(e.to_string())
}

fn seal(t: &mut TransportState, message: &[u8]) -> Result<Vec<Message>, Error> {
	let mut out = Vec::new();
	for piece in codec::split(message) {
		let mut buf = vec![0u8; piece.len() + 16];
		let n = t.write_message(&piece, &mut buf).map_err(proto)?;
		out.push(Message::Binary(buf[..n].to_vec().into()));
	}
	Ok(out)
}

/// Reads until a whole message, or the host's close.
async fn read_one(
	stream: &mut SplitStream<Ws>,
	t: &Mutex<TransportState>,
	joiner: &mut Joiner,
) -> Result<Option<Vec<u8>>, Error> {
	loop {
		match stream.next().await {
			Some(Ok(Message::Binary(b))) => {
				let mut piece = vec![0u8; b.len()];
				let n = t.lock().await.read_message(&b, &mut piece).map_err(proto)?;
				if let Some(m) = joiner.push(&piece[..n]).map_err(proto)? {
					return Ok(Some(m));
				}
			}
			Some(Ok(Message::Close(f))) => {
				return match f.map(|f| u16::from(f.code)) {
					Some(code) if code >= 4000 => Err(Error::Refused(Refused::from_code(code))),
					_ => Ok(None),
				};
			}
			Some(Ok(_)) => continue,
			Some(Err(e)) => return Err(unreachable(e)),
			None => return Ok(None),
		}
	}
}

/// Sends the first message, waits for `ready` within `wait`, then runs the
/// session. Nothing else is sent before `ready`: during a pairing any message
/// would spend the code.
async fn sign_in(
	ws: Ws,
	transport: TransportState,
	hash: Vec<u8>,
	first: Value,
	wait: Duration,
) -> Result<(Conn, Value), Error> {
	let first = codec::json(&first.to_string());
	if first.len() > MAX_FIRST {
		return Err(Error::Invalid("first message"));
	}
	let (mut sink, mut stream) = ws.split();
	let t = Arc::new(Mutex::new(transport));
	let sealed = seal(&mut *t.lock().await, &first)?;
	for m in sealed {
		sink.send(m).await.map_err(unreachable)?;
	}
	let mut joiner = Joiner::new(MAX_FROM_HOST);
	// WebSocket pings keep a NAT open while the desk decides; the host skips
	// them, so they spend nothing.
	let mut keepalive = tokio::time::interval(PING_EVERY);
	keepalive.set_missed_tick_behavior(MissedTickBehavior::Delay);
	keepalive.tick().await;
	let ready = tokio::time::timeout(wait, async {
		loop {
			let next = tokio::select! {
				m = read_one(&mut stream, &t, &mut joiner) => m?,
				_ = keepalive.tick() => {
					sink.send(Message::Ping(Vec::new().into())).await.map_err(unreachable)?;
					continue;
				}
			};
			let Some(m) = next else {
				return Err(Error::Protocol("closed before ready".into()));
			};
			if m.first() != Some(&JSON) {
				continue;
			}
			let v: Value = serde_json::from_slice(&m[1..]).map_err(proto)?;
			match v["type"].as_str() {
				Some("ready") => return Ok(v),
				Some("authError") => {
					let code = v["code"].as_u64().unwrap_or(0) as u16;
					return Err(Error::Refused(Refused::from_code(code)));
				}
				_ => continue,
			}
		}
	})
	.await
	.map_err(|_| Error::TimedOut)??;
	Ok((run(sink, stream, t, joiner, hash), ready))
}

fn run(
	mut sink: SplitSink<Ws, Message>,
	mut stream: SplitStream<Ws>,
	t: Arc<Mutex<TransportState>>,
	mut joiner: Joiner,
	hash: Vec<u8>,
) -> Conn {
	let (out_tx, mut out_rx) = mpsc::channel::<Vec<u8>>(256);
	let (in_tx, in_rx) = mpsc::channel(256);
	let writer_t = t.clone();
	let writer = tokio::spawn(async move {
		let mut ping = tokio::time::interval(PING_EVERY);
		ping.set_missed_tick_behavior(MissedTickBehavior::Delay);
		ping.tick().await;
		loop {
			let message = tokio::select! {
				m = out_rx.recv() => match m { Some(m) => m, None => break },
				_ = ping.tick() => codec::json(&json!({ "type": "ping" }).to_string()),
			};
			let sealed = seal(&mut *writer_t.lock().await, &message);
			let Ok(sealed) = sealed else { break };
			for m in sealed {
				if sink.send(m).await.is_err() {
					return;
				}
			}
		}
		let _ = sink.close().await;
	});
	let reader = tokio::spawn(async move {
		loop {
			let next = tokio::time::timeout(SILENCE, read_one(&mut stream, &t, &mut joiner))
				.await
				.unwrap_or(Err(Error::TimedOut));
			match next {
				Ok(Some(m)) => {
					if in_tx.send(Ok(m)).await.is_err() {
						return;
					}
				}
				Ok(None) => return,
				Err(e) => {
					let _ = in_tx.send(Err(e)).await;
					return;
				}
			}
		}
	});
	Conn { tx: Sender(out_tx), rx: in_rx, tasks: vec![writer, reader], hash }
}

/// Signs in to a paired host.
pub async fn connect(p: &Paired, key: &dyn Signer) -> Result<(Conn, Value), Error> {
	let (ws, transport, hash) = handshake(&p.host_id, &p.host_key, &p.endpoints).await?;
	let sig = key.sign(&proof::message(Purpose::Auth, &hash, &[])).await.map_err(Error::Sign)?;
	let first = json!({ "type": "auth", "deviceId": p.device_id, "sig": B64.encode(sig) });
	sign_in(ws, transport, hash, first, HANDSHAKE).await
}

/// Redeems a pairing code and waits for the desk's Allow. `ready.device` is the
/// new device; keep its id for `connect`.
pub async fn redeem(
	offer: &Offer,
	device_name: &str,
	conn_key: &dyn Signer,
	use_key: &dyn Signer,
) -> Result<(Conn, Value), Error> {
	if device_name.trim().is_empty() || device_name.chars().count() > MAX_NAME {
		return Err(Error::Invalid("device name"));
	}
	let host_key = offer.host_key_bytes().ok_or_else(|| Error::Protocol("bad host key".into()))?;
	let ticket = offer.ticket_bytes().ok_or_else(|| Error::Protocol("bad ticket".into()))?;
	let (ws, transport, hash) = handshake(&offer.host_id, &host_key, &offer.endpoints).await?;
	let sig_conn =
		conn_key.sign(&proof::message(Purpose::Redeem, &hash, &[])).await.map_err(Error::Sign)?;
	let sig_use = use_key
		.sign(&proof::message(Purpose::RegisterUse, &hash, &[]))
		.await
		.map_err(Error::Sign)?;
	let first = json!({
		"type": "redeem",
		"ticket": B64.encode(ticket),
		"deviceName": device_name,
		"connKey": B64.encode(conn_key.public_sec1()),
		"useKey": B64.encode(use_key.public_sec1()),
		"sigConn": B64.encode(sig_conn),
		"sigUse": B64.encode(sig_use),
	});
	sign_in(ws, transport, hash, first, WAIT_FOR_DESK).await
}

/// The key fingerprint the desk shows at Allow, for the phone to show too.
pub fn fingerprint(public_sec1: &[u8]) -> String {
	proof::fingerprint(public_sec1)
}
