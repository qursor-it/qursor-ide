//! The phone listener (F52, ADR-0140): Locus connects here, over Noise NK,
//! never through the desktop protocol. Closed until the desk opens it, and only
//! on a private or Tailscale address. Served only by a server's core.

mod conn;

use std::net::{IpAddr, SocketAddr};
use std::path::PathBuf;
use std::sync::atomic::AtomicUsize;
use std::sync::Arc;
use std::time::Duration;

use parking_lot::Mutex;
use serde::Deserialize;
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio::sync::Notify;
use tracing::{info, warn};

use super::client::Client;
use super::{blocking, parse, Shared};
use crate::error::{AppError, AppResult};
use crate::services::event_sink::CoreEvent;
use crate::services::phones;

/// Orca's port (doc 19); any free one may be chosen.
pub const DEFAULT_PORT: u16 = 6768;
/// The path of the protocol's first version.
pub const PATH: &str = "/locus/1";
/// A Tailscale address may not exist yet when the service starts.
const RETRY_BIND: Duration = Duration::from_secs(30);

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

pub(crate) struct Phone {
	dir: PathBuf,
	key: Mutex<Option<([u8; 32], [u8; 32])>>,
	listener: Mutex<Option<Running>>,
	/// Connections not authenticated yet.
	pending: Arc<AtomicUsize>,
}

struct Running {
	addr: SocketAddr,
	task: tokio::task::AbortHandle,
}

impl Drop for Running {
	fn drop(&mut self) {
		self.task.abort();
	}
}

/// A phone's connection, once its device has signed in.
pub(crate) struct Session {
	pub(crate) device_id: String,
	/// Rung to close the connection: a revoke.
	pub(crate) kick: Notify,
}

impl Phone {
	pub(crate) fn new(core_dir: PathBuf) -> Phone {
		Phone {
			dir: core_dir,
			key: Mutex::new(None),
			listener: Mutex::new(None),
			pending: Arc::default(),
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
}

/// What a phone may see of the core's events. Nothing yet: the dispatcher
/// slice names the few it may.
pub(crate) fn sees(_event: &CoreEvent) -> bool {
	false
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ListenParams {
	bind: Option<String>,
	port: Option<u16>,
}

impl Shared {
	/// `phone.status`.
	fn phone_status(&self) -> AppResult<Value> {
		let addr = self.phone.listener.lock().as_ref().map(|r| r.addr);
		let (_, public) = self.phone.key()?;
		let db = self.core.db.clone();
		let (cap, choice) = db.read(|c| Ok((phones::cap(c)?, phones::listen_choice(c)?)))?;
		Ok(json!({
			"listening": addr.is_some(),
			"bind": addr.map(|a| a.ip().to_string()).or(choice.as_ref().map(|c| c.0.clone())),
			"port": addr.map(|a| a.port()).or(choice.map(|c| c.1)),
			"hostKeyFingerprint": phones::fingerprint(&public),
			"cap": cap,
		}))
	}

	/// `phone.listen {bind, port}`: opens the listener there and remembers it;
	/// `bind: null` closes it.
	async fn phone_listen(self: &Arc<Self>, params: Value) -> AppResult<Value> {
		if !self.service {
			return Err(AppError::InvalidInput("phones connect only to a server's core".into()));
		}
		let p: ListenParams = parse(params)?;
		let db = self.core.db.clone();
		let Some(bind) = p.bind else {
			self.phone.listener.lock().take();
			blocking(move || db.with(|c| phones::set_listen_choice(c, None))).await?;
			return self.phone_status();
		};
		let ip: IpAddr =
			bind.parse().map_err(|_| AppError::InvalidInput(format!("not an address: {bind}")))?;
		if !bind_allowed(ip) {
			return Err(AppError::InvalidInput(format!(
				"{ip} is not loopback, private or Tailscale: a phone listener there would be on the internet"
			)));
		}
		self.phone.key()?;
		let listener = TcpListener::bind((ip, p.port.unwrap_or(DEFAULT_PORT))).await?;
		let port = self.install(listener)?;
		let choice = ip.to_string();
		blocking(move || db.with(|c| phones::set_listen_choice(c, Some((&choice, port))))).await?;
		self.phone_status()
	}

	fn install(self: &Arc<Self>, listener: TcpListener) -> AppResult<u16> {
		let addr = listener.local_addr()?;
		let task = tokio::spawn(accept(listener, self.clone())).abort_handle();
		*self.phone.listener.lock() = Some(Running { addr, task });
		info!(%addr, "phone listener open");
		Ok(addr.port())
	}

	/// At start: the listener the human chose, retried until its address exists.
	pub(crate) fn restore_phone_listener(self: &Arc<Self>) {
		if !self.service {
			return;
		}
		let shared = self.clone();
		tokio::spawn(async move {
			let mut stop = shared.stop.subscribe();
			loop {
				let db = shared.core.db.clone();
				let Ok(Some((bind, port))) = db.read(phones::listen_choice) else { return };
				let Ok(ip) = bind.parse::<IpAddr>() else { return };
				if !bind_allowed(ip) || shared.phone.listener.lock().is_some() {
					return;
				}
				match TcpListener::bind((ip, port)).await {
					Ok(listener) => {
						if let Err(error) = shared.install(listener) {
							warn!(%error, "phone listener not opened");
						}
						return;
					}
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
		method: &str,
		params: Value,
	) -> Option<AppResult<Value>> {
		Some(match method {
			"phone.status" => self.phone_status(),
			"phone.listen" => self.phone_listen(params).await,
			_ => return None,
		})
	}

	/// The phone's own methods (ADR-0139 §3): anything not named is refused.
	/// Every call leaves an audit row, never its params.
	async fn phone_rpc(
		self: &Arc<Self>,
		client: &Arc<Client>,
		method: &str,
		_params: Value,
	) -> AppResult<Value> {
		let Some(session) = client.phone.clone() else {
			return Err(AppError::NotFound(format!("method {method}")));
		};
		let db = self.core.db.clone();
		let id = session.device_id.clone();
		let result = match method {
			"device.self" => {
				let id = id.clone();
				let db = db.clone();
				blocking(move || db.read(|c| phones::get(c, &id)))
					.await
					.and_then(|d| d.ok_or_else(|| AppError::NotFound("device".into())))
					.and_then(super::to_value)
			}
			other => Err(AppError::NotFound(format!("method {other}"))),
		};
		let outcome = match &result {
			Ok(_) => "ok".to_string(),
			// The kind only: an error's message can quote what was sent.
			Err(e) => format!(
				"error:{}",
				serde_json::to_value(e)
					.ok()
					.and_then(|v| v["kind"].as_str().map(String::from))
					.unwrap_or_default()
			),
		};
		let method = method.to_string();
		let now = chrono::Utc::now().timestamp();
		if let Err(error) =
			blocking(move || db.with(|c| phones::audit(c, &id, &method, &outcome, now))).await
		{
			warn!(%error, "phone audit row not written");
		}
		result
	}
}

async fn accept(listener: TcpListener, shared: Arc<Shared>) {
	loop {
		match listener.accept().await {
			Ok((stream, _)) => {
				tokio::spawn(conn::serve(stream, shared.clone()));
			}
			Err(error) => warn!(%error, "phone accept failed"),
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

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
		] {
			assert!(!bind_allowed(no.parse().unwrap()), "{no}");
		}
	}
}
