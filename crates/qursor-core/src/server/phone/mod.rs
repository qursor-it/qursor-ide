//! The phone listener (F52, ADR-0140): Locus connects here, over Noise NK,
//! never through the desktop protocol. Closed until the desk opens it, and only
//! on a private or Tailscale address. Served only by a server's core.

mod confirm;
mod conn;
mod desk;
mod dispatch;
mod lease;
mod pairing;

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock, Weak};
use std::time::{Duration, Instant};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::watch;
use tracing::{info, warn};

use super::client::Client;
use super::{blocking, parse, Shared};
use crate::error::{AppError, AppResult};
use crate::services::phones;
use locus_wire::scopes::{Scope, Scopes};

/// Orca's port (doc 19); any free one may be chosen.
pub const DEFAULT_PORT: u16 = 6768;
/// The path of the protocol's first version.
pub const PATH: &str = "/locus/1";
/// A Tailscale address may not exist yet when the service starts.
const RETRY_BIND: Duration = Duration::from_secs(30);
/// A method name longer than any real one is audited as this.
const MAX_METHOD: usize = 64;
/// Calls of one connection running at once; more are refused, not queued.
const MAX_IN_FLIGHT: usize = 16;

/// Loopback, RFC 1918, Tailscale's 100.64.0.0/10, and IPv6 unique-local
/// fd00::/8 (Tailscale's fd7a:115c:a1e0::/48 is inside it). Anything else,
/// the wildcard included, would put a terminal on the internet (ADR-0140 §1).
pub fn bind_allowed(ip: IpAddr) -> bool {
	match ip {
		IpAddr::V4(v4) => {
			let [a, b, ..] = v4.octets();
			v4.is_loopback() || v4.is_private() || (a == 100 && (64..128).contains(&b))
		}
		IpAddr::V6(v6) => v6.is_loopback() || v6.segments()[0] & 0xff00 == 0xfd00,
	}
}

/// This machine's addresses a listener may bind, with their interface, for the
/// desk to offer (F52). Empty off Unix: the desk then takes a typed address.
fn candidates() -> Vec<Value> {
	#[cfg(unix)]
	{
		let mut out: Vec<Value> = Vec::new();
		let mut head: *mut libc::ifaddrs = std::ptr::null_mut();
		// SAFETY: getifaddrs fills `head` with a list we only read and then
		// free once; each `ifa_addr` is checked for null and its family before
		// it is read as that family's sockaddr.
		unsafe {
			if libc::getifaddrs(&mut head) != 0 {
				return out;
			}
			let mut cur = head;
			while !cur.is_null() {
				let ifa = &*cur;
				cur = ifa.ifa_next;
				if ifa.ifa_addr.is_null() {
					continue;
				}
				let ip: IpAddr = match i32::from((*ifa.ifa_addr).sa_family) {
					libc::AF_INET => {
						let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in);
						IpAddr::from(u32::from_be(sa.sin_addr.s_addr).to_be_bytes())
					}
					libc::AF_INET6 => {
						let sa = &*(ifa.ifa_addr as *const libc::sockaddr_in6);
						IpAddr::from(sa.sin6_addr.s6_addr)
					}
					_ => continue,
				};
				if !bind_allowed(ip) {
					continue;
				}
				let iface = std::ffi::CStr::from_ptr(ifa.ifa_name).to_string_lossy().into_owned();
				let entry = json!({ "ip": ip.to_string(), "iface": iface });
				if !out.contains(&entry) {
					out.push(entry);
				}
			}
			libc::freeifaddrs(head);
		}
		out
	}
	#[cfg(not(unix))]
	Vec::new()
}

pub(crate) struct Phone {
	dir: PathBuf,
	key: Mutex<Option<([u8; 32], [u8; 32])>>,
	listener: Mutex<Option<Running>>,
	/// Bumped by every `phone.listen`, so a restore begun before it cannot undo
	/// the human's newer choice.
	generation: AtomicU64,
	/// Connections not authenticated yet.
	pending: Arc<AtomicUsize>,
	/// Every phone from its proof on, to close them on a revoke or when the
	/// listener closes.
	sessions: Mutex<Vec<Weak<Session>>>,
	/// One per device, not per connection, so a reconnect or a second
	/// connection does not refill it (ADR-0139 §7). Bounded by the paired
	/// devices that signed in since the core started.
	/// Calls, then input frames.
	buckets: Mutex<HashMap<String, (Bucket, Bucket)>>,
	/// Per device, so a reconnect keeps it (ADR-0145).
	leases: Mutex<lease::Leases>,
	offers: Mutex<pairing::Offers>,
}

struct Running {
	addr: SocketAddr,
	task: tokio::task::JoinHandle<()>,
}

/// A token bucket a device's connections share.
type Bucket = Arc<Mutex<dispatch::Bucket>>;

/// A phone's connection, from its proof on.
pub(crate) struct Session {
	pub(crate) device_id: String,
	/// The device's scopes under the cap, fixed for the connection: a change of
	/// either closes the connection, and the phone signs in again with the new
	/// ones (as Orca's credential revision does).
	scopes: Mutex<Scopes>,
	bucket: Bucket,
	in_flight: AtomicUsize,
	/// Set once to close the connection. A `watch`, so a kick that lands before
	/// the connection waits on it is not lost.
	kick: watch::Sender<bool>,
	/// What a lease signature is checked against, once signed in.
	ident: OnceLock<Ident>,
	/// The nonce `lease.challenge` gave, until it is used or expires.
	challenge: Mutex<Option<([u8; 32], Instant)>>,
	/// The call `confirm.prepare` stored, until it is signed or expires.
	confirm: Mutex<Option<confirm::Pending>>,
	/// For input frames, apart from calls: typing is not a flood of requests.
	/// Per device, like the call bucket: a second connection does not double it.
	input: Bucket,
	/// When each terminal was last reported as typed into, for `phoneTyping`.
	typed: Mutex<HashMap<String, Instant>>,
}

/// A signed-in phone's handshake hash, per-use key and name.
pub(crate) struct Ident {
	pub(crate) hash: Vec<u8>,
	pub(crate) use_key: Vec<u8>,
	pub(crate) name: String,
}

impl Session {
	pub(crate) fn kick(&self) {
		self.kick.send_replace(true);
	}

	pub(crate) async fn kicked(&self) {
		let _ = self.kick.subscribe().wait_for(|k| *k).await;
	}

	pub(crate) fn scopes(&self) -> Scopes {
		*self.scopes.lock()
	}

	pub(crate) fn set_scopes(&self, scopes: Scopes) {
		*self.scopes.lock() = scopes;
	}

	/// A slot for one call: `Err(true)` for the first refusal of a run, which
	/// is audited, `Err(false)` for the rest, which are not.
	pub(crate) fn admit(self: &Arc<Self>) -> Result<InFlight, bool> {
		if self.in_flight.fetch_add(1, Ordering::AcqRel) >= MAX_IN_FLIGHT {
			self.in_flight.fetch_sub(1, Ordering::AcqRel);
			return Err(self.bucket.lock().first_refusal());
		}
		let slot = InFlight(self.clone());
		let mut bucket = self.bucket.lock();
		if bucket.take(std::time::Instant::now()) {
			Ok(slot)
		} else {
			Err(bucket.first_refusal())
		}
	}

	pub(crate) fn bind(&self, ident: Ident) {
		let _ = self.ident.set(ident);
	}

	pub(crate) fn name(&self) -> &str {
		self.ident.get().map_or("", |i| i.name.as_str())
	}

	/// Whether a `phoneTyping` for `terminal_id` is due: at most every 2 s.
	pub(crate) fn typing_due(&self, terminal_id: &str, now: Instant) -> bool {
		let mut typed = self.typed.lock();
		match typed.get(terminal_id) {
			Some(at) if now.duration_since(*at) < Duration::from_secs(2) => false,
			_ => {
				typed.insert(terminal_id.to_string(), now);
				true
			}
		}
	}

	/// Whether this event goes to this phone.
	pub(crate) fn sees(&self, event_visible_to_phones: bool) -> bool {
		event_visible_to_phones && self.scopes().has(Scope::Read)
	}
}

/// A call of a phone's that is running; ends when dropped.
pub(crate) struct InFlight(Arc<Session>);

impl Drop for InFlight {
	fn drop(&mut self) {
		self.0.in_flight.fetch_sub(1, Ordering::AcqRel);
	}
}

impl Phone {
	pub(crate) fn new(core_dir: PathBuf) -> Phone {
		Phone {
			dir: core_dir,
			key: Mutex::new(None),
			listener: Mutex::new(None),
			generation: AtomicU64::new(0),
			pending: Arc::default(),
			sessions: Mutex::default(),
			buckets: Mutex::default(),
			leases: Mutex::default(),
			offers: Mutex::new(pairing::Offers::new()),
		}
	}

	/// The host's static key, read or minted once.
	pub(crate) fn key(&self) -> AppResult<([u8; 32], [u8; 32])> {
		let mut key = self.key.lock();
		if let Some(k) = *key {
			return Ok(k);
		}
		let k = super::record::phone_host_key(&self.dir)?;
		*key = Some(k);
		Ok(k)
	}

	pub(crate) fn register(&self, device_id: &str) -> Arc<Session> {
		let (bucket, input) = self
			.buckets
			.lock()
			.entry(device_id.to_string())
			.or_insert_with(|| {
				(
					Arc::new(Mutex::new(dispatch::Bucket::new())),
					Arc::new(Mutex::new(dispatch::Bucket::input())),
				)
			})
			.clone();
		let session = Arc::new(Session {
			device_id: device_id.to_string(),
			scopes: Mutex::new(Scopes::NONE),
			bucket,
			in_flight: AtomicUsize::new(0),
			kick: watch::channel(false).0,
			ident: OnceLock::new(),
			challenge: Mutex::new(None),
			confirm: Mutex::new(None),
			input,
			typed: Mutex::default(),
		});
		let mut sessions = self.sessions.lock();
		sessions.retain(|w| w.strong_count() > 0);
		sessions.push(Arc::downgrade(&session));
		session
	}

	/// Whether `device_id` may type now; a yes extends its lease.
	pub(crate) fn may_type(&self, device_id: &str) -> bool {
		self.leases.lock().type_(device_id, Instant::now())
	}

	/// A phone signed in: its device's lease is kept if it was away under 60 s.
	pub(crate) fn lease_back(&self, device_id: &str) {
		self.leases.lock().back(device_id, Instant::now());
	}

	/// A phone's connection ended: the device's last starts the 60 s it may be
	/// away with its lease.
	pub(crate) fn lease_left(&self, device_id: &str) {
		self.leases.lock().left(device_id, Instant::now());
	}

	/// Closes every phone of `device_id`, or every phone with `None`, and ends
	/// their leases: they sign in again under what changed. The sessions are
	/// marked under the leases' lock, so a `lease.open` cannot land between.
	pub(crate) fn kick(&self, device_id: Option<&str>) {
		let mut leases = self.leases.lock();
		leases.end(device_id);
		for s in self.sessions.lock().iter().filter_map(Weak::upgrade) {
			if device_id.is_none_or(|id| s.device_id == id) {
				s.kick();
			}
		}
	}

	/// Closes the listener and every phone on it. Waits for the accept task to
	/// end: an abort alone frees the socket later, and the same port would still
	/// be taken.
	async fn close(&self) {
		let running = self.listener.lock().take();
		if let Some(r) = running {
			r.task.abort();
			let _ = r.task.await;
		}
		self.end_offers();
		self.kick(None);
	}
}

pub(crate) use dispatch::sees;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListenParams {
	bind: Option<String>,
	port: Option<u16>,
}

impl Shared {
	/// `phone.status`.
	async fn phone_status(&self) -> AppResult<Value> {
		if !self.service {
			return Ok(json!({ "available": false, "listening": false }));
		}
		let addr = self.phone.listener.lock().as_ref().map(|r| r.addr);
		let (_, public) = self.phone.key()?;
		let db = self.core.db.clone();
		let (cap, choice) =
			blocking(move || db.read(|c| Ok((phones::cap(c)?, phones::listen_choice(c)?)))).await?;
		Ok(json!({
			"available": true,
			"listening": addr.is_some(),
			"bind": addr.map(|a| a.ip().to_string()).or(choice.as_ref().map(|c| c.0.clone())),
			"port": addr.map(|a| a.port()).or(choice.map(|c| c.1)),
			"hostKeyFingerprint": phones::fingerprint(&public),
			"cap": cap,
			"candidates": candidates(),
		}))
	}

	/// `phone.listen {bind, port}`: opens the listener there and remembers it;
	/// `bind: null` closes it and every phone on it.
	async fn phone_listen(self: &Arc<Self>, params: Value) -> AppResult<Value> {
		if !self.service {
			return Err(AppError::InvalidInput("phones connect only to a server's core".into()));
		}
		let p: ListenParams = parse(params)?;
		self.phone.generation.fetch_add(1, Ordering::SeqCst);
		let db = self.core.db.clone();
		let Some(bind) = p.bind else {
			self.phone.close().await;
			blocking(move || db.with(|c| phones::set_listen_choice(c, None))).await?;
			return self.phone_status().await;
		};
		let ip: IpAddr =
			bind.parse().map_err(|_| AppError::InvalidInput(format!("not an address: {bind}")))?;
		if !bind_allowed(ip) {
			return Err(AppError::InvalidInput(format!(
				"{ip} is not loopback, private or Tailscale: a phone listener there would be on the internet"
			)));
		}
		self.phone.key()?;
		// The old one first, so the same address and port can be bound again.
		self.phone.close().await;
		let listener = TcpListener::bind((ip, p.port.unwrap_or(DEFAULT_PORT))).await?;
		let port = self.install(listener)?;
		let choice = ip.to_string();
		blocking(move || db.with(|c| phones::set_listen_choice(c, Some((&choice, port))))).await?;
		self.phone_status().await
	}

	fn install(self: &Arc<Self>, listener: TcpListener) -> AppResult<u16> {
		let addr = listener.local_addr()?;
		let task = tokio::spawn(accept(listener, self.clone()));
		*self.phone.listener.lock() = Some(Running { addr, task });
		info!(%addr, "phone listener open");
		Ok(addr.port())
	}

	/// At start: the listener the human chose, retried until its address exists,
	/// unless a `phone.listen` comes first.
	pub(crate) fn restore_phone_listener(self: &Arc<Self>) {
		if !self.service {
			return;
		}
		let shared = self.clone();
		let generation = shared.phone.generation.load(Ordering::SeqCst);
		tokio::spawn(async move {
			let mut stop = shared.stop.subscribe();
			let current = || shared.phone.generation.load(Ordering::SeqCst) == generation;
			loop {
				let db = shared.core.db.clone();
				let Ok(Some((bind, port))) = db.read(phones::listen_choice) else { return };
				let Ok(ip) = bind.parse::<IpAddr>() else { return };
				if !bind_allowed(ip) || !current() {
					return;
				}
				match TcpListener::bind((ip, port)).await {
					// Checked again after the await, under no lock a listen needs.
					Ok(listener) if current() => {
						if let Err(error) = shared.install(listener) {
							warn!(%error, "phone listener not opened");
						}
						return;
					}
					Ok(_) => return,
					Err(error) => {
						warn!(%error, %ip, port, "phone listener not opened yet; retrying")
					}
				}
				tokio::select! {
					_ = stop.wait_for(|s| *s) => return,
					_ = tokio::time::sleep(RETRY_BIND) => {}
				}
			}
		});
	}

	/// The desk's methods for phones; `None` for any other method.
	pub(crate) async fn phone_desk_rpc(
		self: &Arc<Self>,
		client: &Arc<Client>,
		method: &str,
		params: Value,
	) -> Option<AppResult<Value>> {
		// Only the desktop may pair a phone or change what one may do; any
		// client may list and revoke (ADR-0146). `clientType` is self-declared,
		// so this is friction against an agent that holds the core's secret, not
		// a boundary: the server's user is trusted (ADR-0142, ADR-0143).
		let desk_only = !matches!(method, "phone.status" | "phone.devices" | "phone.revoke")
			&& method.starts_with("phone.");
		if desk_only && !client.is_desktop() {
			return Some(Err(AppError::Unauthenticated(format!(
				"{method} is for the desktop app"
			))));
		}
		Some(match method {
			"phone.status" => self.phone_status().await,
			"phone.listen" => self.phone_listen(params).await,
			"phone.offer" => self.phone_offer(client, params),
			"phone.cancelOffer" => self.phone_cancel_offer(client, params),
			"phone.allow" => self.phone_allow(client, params).await,
			"phone.devices" => self.phone_devices().await,
			"phone.revoke" => self.phone_revoke(client.is_desktop(), params).await,
			"phone.setScopes" => self.phone_set_scopes(params).await,
			"phone.setCap" => self.phone_set_cap(params).await,
			"phone.audit" => self.phone_audit(params).await,
			_ => return None,
		})
	}

	/// The phone's own methods (ADR-0139 §3): the table in `dispatch` is the
	/// allowlist, each method under its scope; an allowed call runs the desktop
	/// protocol's own implementation. Every call leaves an audit row, never its
	/// params.
	async fn phone_rpc(
		self: &Arc<Self>,
		client: &Arc<Client>,
		method: &str,
		params: Value,
	) -> AppResult<Value> {
		let Some(session) = client.phone.clone() else {
			return Err(AppError::NotFound(format!("method {}", short(method))));
		};
		let (result, outcome) = self.phone_call(client, &session, method, params).await;
		let outcome = outcome.unwrap_or_else(|| match &result {
			Ok(_) => "ok".to_string(),
			// The kind only: an error's message can quote what was sent.
			Err(e) => format!(
				"error:{}",
				serde_json::to_value(e)
					.ok()
					.and_then(|v| v["kind"].as_str().map(String::from))
					.unwrap_or_default()
			),
		});
		self.phone_audit_row(&session.device_id, method, outcome).await;
		result
	}

	pub(crate) async fn phone_audit_row(&self, device_id: &str, method: &str, outcome: String) {
		let (db, id) = (self.core.db.clone(), device_id.to_string());
		let method = short(method).to_string();
		let now = chrono::Utc::now().timestamp();
		if let Err(error) =
			blocking(move || db.with(|c| phones::audit(c, &id, &method, &outcome, now))).await
		{
			warn!(%error, "phone audit row not written");
		}
	}

	/// The call itself, and the audit outcome when it is a refusal.
	async fn phone_call(
		self: &Arc<Self>,
		client: &Arc<Client>,
		session: &Arc<Session>,
		method: &str,
		mut params: Value,
	) -> (AppResult<Value>, Option<String>) {
		// Before the table: these two carry another call (ADR-0148).
		match method {
			"confirm.prepare" => return (self.confirm_prepare(session, params), None),
			"confirm.run" => return self.confirm_run(client, session, params).await,
			_ => {}
		}
		let Some(scope) = dispatch::scope_of(method) else {
			let e = AppError::NotFound(format!("method {}", short(method)));
			return (Err(e), Some("denied:unknown".into()));
		};
		let scopes = session.scopes();
		let refuse = |what: &str| {
			let e = AppError::Unauthenticated(format!("this phone may not {what}"));
			(Err(e), Some("denied:scope".to_string()))
		};
		if !scopes.has(scope) {
			return refuse(method);
		}
		// Run is confirmed with a signature (ADR-0148); No is a plain answer.
		if method == "agentTerminal.answer" && params.get("run") != Some(&Value::Bool(false)) {
			let e = AppError::Unauthenticated("Run needs a signed confirmation".into());
			return (Err(e), Some("denied:confirm".into()));
		}
		// An edited command is typing: it needs `input` as well (ADR-0139 §2).
		if method == "agentTerminal.answer"
			&& params.get("command").and_then(Value::as_str).is_some_and(|c| !c.trim().is_empty())
			&& !scopes.has(Scope::Input)
		{
			return refuse("edit a command");
		}
		// A delegated session is launched by the desk (F50), never by a phone.
		if method == "terminal.spawn"
			&& params
				.get("sessionId")
				.and_then(Value::as_str)
				.is_some_and(|id| self.core.terminals.delegations.is_child(id))
		{
			return refuse("launch a delegated session");
		}
		if method == "terminal.spawn" {
			// A first message for the agent is typing (ADR-0139 §2).
			if params.get("initialPrompt").and_then(Value::as_str).is_some_and(|p| !p.is_empty())
				&& !scopes.has(Scope::Input)
			{
				return refuse("send a first message");
			}
			// A tab's key is a desk's (ADR-0136): a phone must not take one over.
			if let Some(p) = params.as_object_mut() {
				p.remove("clientKey");
			}
		}
		let db = self.core.db.clone();
		let id = session.device_id.clone();
		let result = match method {
			"lease.challenge" => lease_challenge(session),
			"lease.open" => self.lease_open(session, params),
			// Replayed to the desk at its hello; a phone asks (ADR-0148).
			"agentTerminal.pending" => super::to_value(self.core.confirmations.pending()),
			"device.self" => blocking(move || db.read(|c| phones::get(c, &id)))
				.await
				.and_then(|d| d.ok_or_else(|| AppError::NotFound("device".into())))
				.and_then(super::to_value),
			"device.revokeSelf" => {
				let who = id.clone();
				let now = chrono::Utc::now().timestamp();
				let revoked = blocking(move || {
					db.with(|c| phones::revoke(c, &id, "revoked by the phone", now))
				})
				.await;
				// After the reply is queued, so the phone learns it worked; every
				// connection of the device, not only this one.
				let shared = self.clone();
				tokio::spawn(async move {
					tokio::time::sleep(Duration::from_millis(200)).await;
					shared.phone.kick(Some(&who));
				});
				revoked.map(|_| Value::Null)
			}
			_ => self.rpc(client, method, params).await,
		};
		(result, None)
	}
}

/// `lease.challenge`: a nonce for the per-use key to sign, one at a time,
/// valid 60 s.
fn lease_challenge(session: &Session) -> AppResult<Value> {
	let mut nonce = [0u8; 32];
	getrandom::fill(&mut nonce).map_err(|e| AppError::Io(e.to_string()))?;
	*session.challenge.lock() = Some((nonce, Instant::now()));
	Ok(json!({ "nonce": B64.encode(nonce) }))
}

#[derive(Deserialize)]
struct LeaseOpen {
	sig: String,
}

impl Shared {
	/// `lease.open {sig}`: the per-use key's signature over the challenge and
	/// this connection's handshake (ADR-0145). Opens the device's lease for 10
	/// minutes, at most an hour; how long it lasts without typing and at the
	/// most, in ms from now, so neither side's clock matters.
	fn lease_open(&self, session: &Session, params: Value) -> AppResult<Value> {
		let LeaseOpen { sig } = parse(params)?;
		let Some((nonce, at)) = session.challenge.lock().take() else {
			return Err(AppError::InvalidInput("ask for a challenge first".into()));
		};
		if at.elapsed() >= lease::CHALLENGE {
			return Err(AppError::InvalidInput("the challenge expired; ask again".into()));
		}
		let Some(ident) = session.ident.get() else {
			return Err(AppError::Unauthenticated("not signed in".into()));
		};
		let sig = B64.decode(sig).unwrap_or_default();
		if !locus_wire::proof::verify(
			&ident.use_key,
			locus_wire::proof::Purpose::Lease,
			&ident.hash,
			&[&nonce],
			&sig,
		) {
			return Err(AppError::Unauthenticated("the lease signature does not verify".into()));
		}
		let mut leases = self.phone.leases.lock();
		// A revoke or a scope change since the call began ends this connection:
		// it must not leave a lease behind for the next one.
		if *session.kick.borrow() {
			return Err(AppError::Unauthenticated("this phone signs in again".into()));
		}
		let (idle, cap) = leases.open(&session.device_id, Instant::now());
		Ok(json!({ "idleMs": idle.as_millis() as u64, "capMs": cap.as_millis() as u64 }))
	}
}

/// A method name as audited: one longer than any real name is not kept.
fn short(method: &str) -> &str {
	if method.len() <= MAX_METHOD {
		method
	} else {
		"(too long)"
	}
}

async fn accept(listener: TcpListener, shared: Arc<Shared>) {
	let mut stop = shared.stop.subscribe();
	loop {
		tokio::select! {
			_ = stop.wait_for(|s| *s) => return,
			accepted = listener.accept() => match accepted {
				Ok((stream, _)) => {
					tokio::spawn(conn::serve(stream, shared.clone()));
				}
				Err(error) => warn!(%error, "phone accept failed"),
			},
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn the_candidates_are_bindable_and_include_loopback() {
		let found = candidates();
		for c in &found {
			assert!(bind_allowed(c["ip"].as_str().unwrap().parse().unwrap()), "{c}");
		}
		#[cfg(unix)]
		assert!(found.iter().any(|c| c["ip"] == "127.0.0.1"), "{found:?}");
	}

	#[test]
	fn only_loopback_private_and_tailscale_binds_are_allowed() {
		for ok in [
			"127.0.0.1",
			"::1",
			"10.0.0.5",
			"172.16.1.1",
			"192.168.1.9",
			"100.64.0.1",
			"100.127.255.254",
			"fd7a:115c:a1e0::1",
			"fd00::1",
		] {
			assert!(bind_allowed(ok.parse().unwrap()), "{ok}");
		}
		for no in [
			"0.0.0.0",
			"::",
			"8.8.8.8",
			"100.128.0.1",
			"100.63.0.1",
			"2001:db8::1",
			"fe80::1",
			"fc00::1",
			"169.254.1.1",
			"::ffff:10.0.0.5",
		] {
			assert!(!bind_allowed(no.parse().unwrap()), "{no}");
		}
	}
}
