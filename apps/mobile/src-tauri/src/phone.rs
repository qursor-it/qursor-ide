//! What the phone keeps and does for its hosts (F52): `hosts.json`, its keys,
//! pairing and signing in. No Tauri here, so the tests run it against a core.

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use locus_client::locus_wire::codec::MAX_NAME;
use locus_client::locus_wire::offer::Offer;
use locus_client::{Conn, Paired, Proofs, Refused, Signer};
use serde::{Deserialize, Serialize};
use serde_json::Value;

/// A host this phone is paired to. Nothing secret: the keys are elsewhere.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedHost {
	pub host_id: String,
	pub host_name: String,
	/// The host's Noise key, base64url, as the code gave it.
	pub host_key: String,
	pub endpoints: Vec<String>,
	pub device_id: String,
	pub device_name: String,
	pub role: String,
	pub scopes: Vec<String>,
	/// The host refused this phone's key (4001 or 4003): only a new code helps.
	pub pair_again: bool,
	/// `software` for a development key (ADR-0144); the Keystore's later.
	pub key_kind: String,
}

/// The `{kind, message}` the WebView's `isAppError` reads.
#[derive(Debug, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct Error {
	kind: &'static str,
	message: String,
}

impl Error {
	pub(crate) fn new(kind: &'static str, message: impl Into<String>) -> Error {
		Error { kind, message: message.into() }
	}

	pub fn cancelled() -> Error {
		Error::new("Process", "Pairing cancelled")
	}
}

impl From<locus_client::Error> for Error {
	fn from(e: locus_client::Error) -> Error {
		use locus_client::Error as E;
		let kind = match &e {
			E::Refused(Refused::Denied) => "Unauthenticated",
			E::Refused(Refused::OfferInvalid) => "InvalidInput",
			E::Refused(Refused::BadProof | Refused::PairAgain) => "Unauthenticated",
			E::Unreachable(_) | E::TimedOut | E::Refused(_) => "Disconnected",
			E::Invalid(_) => "InvalidInput",
			E::Protocol(_) | E::Sign(_) => "Process",
		};
		let message = match &e {
			E::Refused(Refused::Denied) => "The desk did not allow this phone".to_string(),
			E::Refused(Refused::OfferInvalid) => {
				"This code is used, cancelled or expired: make a new one".to_string()
			}
			E::Refused(Refused::BadProof | Refused::PairAgain) => {
				"The host no longer knows this phone: pair it again".to_string()
			}
			other => other.to_string(),
		};
		Error::new(kind, message)
	}
}

/// The two keys a pairing registers (ADR-0141 §2).
struct Keys {
	conn: Box<dyn Signer>,
	per_use: Box<dyn Signer>,
	kind: &'static str,
}

pub struct Phone {
	file: PathBuf,
	hosts: Mutex<Vec<PairedHost>>,
	keys: Option<Keys>,
}

const NO_KEY: &str = "This build cannot pair yet: it has no Keystore key";

impl Phone {
	/// Reads `dir/hosts.json`; a missing file is no host yet.
	pub fn open(dir: &Path) -> Result<Phone, Error> {
		std::fs::create_dir_all(dir).map_err(io)?;
		let file = dir.join("hosts.json");
		let hosts = match std::fs::read(&file) {
			// A damaged list is set aside, not fatal: its hosts pair again.
			Ok(bytes) => serde_json::from_slice(&bytes).unwrap_or_else(|_| {
				let _ = std::fs::rename(&file, file.with_extension("json.damaged"));
				Vec::new()
			}),
			Err(e) if e.kind() == std::io::ErrorKind::NotFound => Vec::new(),
			Err(e) => return Err(io(e)),
		};
		Ok(Phone { file, hosts: Mutex::new(hosts), keys: keys(dir)? })
	}

	pub fn hosts(&self) -> Vec<PairedHost> {
		self.lock().clone()
	}

	/// The connection key's, which the desk shows at Allow.
	pub fn fingerprint(&self) -> Result<String, Error> {
		let keys = self.keys()?;
		Ok(locus_client::fingerprint(&keys.conn.public_sec1()))
	}

	/// Redeems a code and waits for the desk's Allow; keeps the host.
	pub async fn pair(&self, link: &str, device_name: &str) -> Result<PairedHost, Error> {
		let keys = self.keys()?;
		let offer =
			Offer::from_url(link.trim()).map_err(|e| Error::new("InvalidInput", e.to_string()))?;
		let name = device_name.trim();
		if name.is_empty() {
			return Err(Error::new("InvalidInput", "Give this phone a name"));
		}
		let name = marked(name, keys.kind);
		let (conn, ready) =
			locus_client::redeem(&offer, &name, &*keys.conn, &*keys.per_use).await?;
		drop(conn);
		let device = &ready["device"];
		let text = |v: &Value| v.as_str().unwrap_or_default().to_string();
		let host = PairedHost {
			host_id: offer.host_id.clone(),
			host_name: offer.host_name.clone(),
			host_key: offer.host_key.clone(),
			endpoints: offer.endpoints.clone(),
			device_id: text(&device["id"]),
			device_name: text(&device["name"]),
			role: text(&device["role"]),
			scopes: device["scopes"]
				.as_array()
				.map(|a| a.iter().map(text).collect())
				.unwrap_or_default(),
			pair_again: false,
			key_kind: keys.kind.to_string(),
		};
		if host.device_id.is_empty() {
			return Err(Error::new("Process", "the host's ready named no device"));
		}
		self.change(|hosts| {
			hosts.retain(|h| h.host_id != host.host_id);
			hosts.push(host.clone());
		})?;
		Ok(host)
	}

	/// Signs in to a paired host. A refused key marks it "pair again".
	pub async fn connect(&self, host_id: &str) -> Result<(Conn, Value), Error> {
		let keys = self.keys()?;
		let host = self
			.hosts()
			.into_iter()
			.find(|h| h.host_id == host_id)
			.ok_or_else(|| Error::new("NotFound", "This host is not paired"))?;
		if host.pair_again {
			return Err(locus_client::Error::Refused(Refused::PairAgain).into());
		}
		let host_key =
			B64.decode(&host.host_key)
				.ok()
				.and_then(|k| <[u8; 32]>::try_from(k).ok())
				.ok_or_else(|| Error::new("Process", "hosts.json holds a damaged host key"))?;
		let paired = Paired {
			host_id: host.host_id.clone(),
			host_key,
			endpoints: host.endpoints.clone(),
			device_id: host.device_id.clone(),
		};
		match locus_client::connect(&paired, &*keys.conn).await {
			Err(e @ locus_client::Error::Refused(Refused::BadProof | Refused::PairAgain)) => {
				self.change(|hosts| {
					// Only this pairing: a newer one of the same host is not refused.
					for h in hosts
						.iter_mut()
						.filter(|h| h.host_id == host_id && h.device_id == host.device_id)
					{
						h.pair_again = true;
					}
				})?;
				Err(e.into())
			}
			other => Ok(other?),
		}
	}

	/// The per-use key's proof that opens a session's input lease (ADR-0145).
	pub async fn lease_proof(&self, proofs: &Proofs, nonce: &[u8]) -> Result<[u8; 64], Error> {
		Ok(proofs.lease(&*self.keys()?.per_use, nonce).await?)
	}

	pub async fn confirm_proof(
		&self,
		proofs: &Proofs,
		nonce: &[u8],
		summary: &str,
	) -> Result<[u8; 64], Error> {
		Ok(proofs.confirm(&*self.keys()?.per_use, nonce, summary).await?)
	}

	/// Forgets a host here; the host is told first by `device.revokeSelf`.
	pub fn forget(&self, host_id: &str) -> Result<(), Error> {
		self.change(|hosts| hosts.retain(|h| h.host_id != host_id))
	}

	fn keys(&self) -> Result<&Keys, Error> {
		self.keys.as_ref().ok_or_else(|| Error::new("Unauthenticated", NO_KEY))
	}

	fn lock(&self) -> std::sync::MutexGuard<'_, Vec<PairedHost>> {
		self.hosts.lock().unwrap_or_else(|p| p.into_inner())
	}

	/// Changes the list and writes it whole: a temp file, then a rename.
	fn change(&self, f: impl FnOnce(&mut Vec<PairedHost>)) -> Result<(), Error> {
		let mut hosts = self.lock();
		let mut next = hosts.clone();
		f(&mut next);
		let tmp = self.file.with_extension("json.tmp");
		let json =
			serde_json::to_vec_pretty(&next).map_err(|e| Error::new("Process", e.to_string()))?;
		write_synced(&tmp, &json, false)?;
		std::fs::rename(&tmp, &self.file).map_err(io)?;
		*hosts = next;
		Ok(())
	}
}

fn io(e: std::io::Error) -> Error {
	Error::new("Io", e.to_string())
}

/// The name the desk shows at Allow: a development key says so (ADR-0144).
fn marked(name: &str, kind: &str) -> String {
	if kind != "software" {
		return name.to_string();
	}
	const MARK: &str = " (dev key)";
	let room = MAX_NAME - MARK.chars().count();
	format!("{}{MARK}", name.chars().take(room).collect::<String>())
}

/// Development builds only: software keys in the app's data (ADR-0144). A
/// release build has none and refuses to pair.
#[cfg(debug_assertions)]
fn keys(dir: &Path) -> Result<Option<Keys>, Error> {
	use locus_client::locus_wire::p256::ecdsa::SigningKey;
	use locus_client::SoftSigner;
	let soft = |name: &str| -> Result<Box<dyn Signer>, Error> {
		let path = dir.join(name);
		match std::fs::read(&path) {
			Ok(bytes) => match SigningKey::from_slice(&bytes) {
				Ok(key) => return Ok(Box::new(SoftSigner(key))),
				// Set aside: hosts refuse the new key, and say to pair again.
				Err(_) => std::fs::rename(&path, path.with_extension("damaged")).map_err(io)?,
			},
			Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
			Err(e) => return Err(io(e)),
		}
		let mut bytes = vec![0u8; 32];
		getrandom::fill(&mut bytes).map_err(|e| Error::new("Process", e.to_string()))?;
		let key =
			SigningKey::from_slice(&bytes).map_err(|e| Error::new("Process", e.to_string()))?;
		write_synced(&path, &bytes, true)?;
		Ok(Box::new(SoftSigner(key)))
	};
	Ok(Some(Keys { conn: soft("dev-conn.key")?, per_use: soft("dev-use.key")?, kind: "software" }))
}

#[cfg(not(debug_assertions))]
fn keys(_dir: &Path) -> Result<Option<Keys>, Error> {
	Ok(None)
}

/// Written and on disk before it is used, so a power loss leaves no short file.
/// `private`: a new file, readable by this app's user only.
fn write_synced(path: &Path, bytes: &[u8], private: bool) -> Result<(), Error> {
	use std::io::Write;
	let mut options = std::fs::OpenOptions::new();
	options.write(true);
	if private {
		options.create_new(true);
		#[cfg(unix)]
		std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
	} else {
		options.create(true).truncate(true);
	}
	options
		.open(path)
		.and_then(|mut f| {
			f.write_all(bytes)?;
			f.sync_all()
		})
		.map_err(io)
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_dev_key_says_so_within_the_name_limit() {
		assert_eq!(marked("Pixel", "software"), "Pixel (dev key)");
		assert_eq!(marked("Pixel", "keystore"), "Pixel");
		let long = "x".repeat(80);
		assert_eq!(marked(&long, "software").chars().count(), MAX_NAME);
	}

	#[test]
	fn damaged_files_are_set_aside_and_the_app_still_opens() {
		let dir = tempfile::tempdir().unwrap();
		std::fs::write(dir.path().join("hosts.json"), b"{trunc").unwrap();
		std::fs::write(dir.path().join("dev-conn.key"), b"").unwrap();
		let phone = Phone::open(dir.path()).unwrap();
		assert!(phone.hosts().is_empty());
		assert!(phone.fingerprint().is_ok());
		assert!(dir.path().join("hosts.json.damaged").exists());
		assert!(dir.path().join("dev-conn.damaged").exists());
	}

	#[test]
	fn keys_and_hosts_survive_a_restart() {
		let dir = tempfile::tempdir().unwrap();
		let first = Phone::open(dir.path()).unwrap();
		let print = first.fingerprint().unwrap();
		first
			.change(|h| {
				h.push(PairedHost {
					host_id: "h".into(),
					host_name: "vps".into(),
					host_key: "k".into(),
					endpoints: vec![],
					device_id: "d".into(),
					device_name: "p".into(),
					role: "owner".into(),
					scopes: vec![],
					pair_again: false,
					key_kind: "software".into(),
				})
			})
			.unwrap();
		let again = Phone::open(dir.path()).unwrap();
		assert_eq!(again.fingerprint().unwrap(), print);
		assert_eq!(again.hosts().len(), 1);
		again.forget("h").unwrap();
		assert!(Phone::open(dir.path()).unwrap().hosts().is_empty());
		#[cfg(unix)]
		{
			use std::os::unix::fs::PermissionsExt;
			let mode =
				std::fs::metadata(dir.path().join("dev-conn.key")).unwrap().permissions().mode();
			assert_eq!(mode & 0o777, 0o600);
		}
	}
}
