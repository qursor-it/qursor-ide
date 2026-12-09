//! Locus (F52): the screens are the WebView's; Rust keeps the hosts and keys
//! (`phone`, the Keystore's in `keystore`) and carries each session, so the WebView's `@factorai/core-client`
//! sees one socket per host.

pub mod keystore;
pub mod phone;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use phone::{Error, PairedHost, Phone};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::webview::PageLoadEvent;
use tauri::{AppHandle, Emitter, Manager, State};
use tokio::sync::Notify;

/// A session's sender and proofs once it signed in, and its task.
type Open = (Option<(locus_client::Sender, locus_client::Proofs)>, JoinHandle<()>);

/// The sessions the WebView opened, by the id `locus_open` gave it.
#[derive(Default)]
struct Sessions {
	next: AtomicU32,
	/// The sender is `None` until the session signed in.
	open: Mutex<HashMap<u32, Open>>,
	/// Rings to give up the pairing that waits for the desk, if any.
	pairing: Mutex<Option<Arc<Notify>>>,
}

impl Sessions {
	fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Open>> {
		self.open.lock().unwrap_or_else(|p| p.into_inner())
	}

	/// Gives up a waiting pairing; `next` takes its place.
	fn swap_pairing(&self, next: Option<Arc<Notify>>) {
		let old =
			std::mem::replace(&mut *self.pairing.lock().unwrap_or_else(|p| p.into_inner()), next);
		if let Some(old) = old {
			old.notify_one();
		}
	}

	/// Everything the page held: a reloaded page cannot reach it again.
	fn drop_all(&self) {
		self.swap_pairing(None);
		for (_, (_, task)) in self.lock().drain() {
			task.abort();
		}
	}
}

/// Tells the WebView to ask for the biometric again (ADR-0149 §3).
fn locked(app: &AppHandle, e: Error) -> Error {
	if e.is_locked() {
		let _ = app.emit("locus://locked", ());
	}
	e
}

/// The biometric check when Locus opens; it also loads the Keystore's keys.
/// Off Android there is nothing to check.
#[tauri::command]
async fn locus_unlock(app: AppHandle, phone: State<'_, Arc<Phone>>) -> Result<(), Error> {
	#[cfg(target_os = "android")]
	{
		let keys = keystore::unlock(&app)
			.await
			.map_err(|code| Error::from(locus_client::Error::Sign(code)))?;
		phone.unlocked(keys.conn, keys.per_use, keys.created)?;
	}
	#[cfg(not(target_os = "android"))]
	let _ = (app, phone);
	Ok(())
}

#[tauri::command]
fn locus_hosts(phone: State<'_, Arc<Phone>>) -> Vec<PairedHost> {
	phone.hosts()
}

#[tauri::command]
fn locus_fingerprint(app: AppHandle, phone: State<'_, Arc<Phone>>) -> Result<String, Error> {
	phone.fingerprint().map_err(|e| locked(&app, e))
}

/// Locus is locked (hidden too long): no key signs until the next unlock.
/// Off Android the development keys stay; there is no biometric to ask.
#[tauri::command]
fn locus_lock(phone: State<'_, Arc<Phone>>) {
	#[cfg(target_os = "android")]
	phone.lock_keys();
	#[cfg(not(target_os = "android"))]
	let _ = phone;
}

/// Waits for the desk's Allow; a newer pairing, `locus_cancel_pair` or a page
/// load gives it up, which closes its socket and spends the code.
#[tauri::command]
async fn locus_pair(
	app: AppHandle,
	phone: State<'_, Arc<Phone>>,
	sessions: State<'_, Arc<Sessions>>,
	link: String,
	device_name: String,
) -> Result<PairedHost, Error> {
	let cancel = Arc::new(Notify::new());
	sessions.swap_pairing(Some(cancel.clone()));
	tokio::select! {
		paired = phone.pair(&link, &device_name) => paired.map_err(|e| locked(&app, e)),
		_ = cancel.notified() => Err(Error::cancelled()),
	}
}

#[tauri::command]
fn locus_cancel_pair(sessions: State<'_, Arc<Sessions>>) {
	sessions.swap_pairing(None);
}

#[tauri::command]
fn locus_forget(phone: State<'_, Arc<Phone>>, host_id: String) -> Result<(), Error> {
	phone.forget(&host_id)
}

/// Signs in to a host and streams its messages to `on`, each with its type
/// byte (0 for JSON, else a terminal frame), as the core sends them; the first
/// is the core's `ready`. An empty message says the session ended.
#[tauri::command]
fn locus_open(
	app: AppHandle,
	phone: State<'_, Arc<Phone>>,
	sessions: State<'_, Arc<Sessions>>,
	host_id: String,
	on: Channel<InvokeResponseBody>,
) -> u32 {
	let id = sessions.next.fetch_add(1, Ordering::Relaxed);
	let (phone, all) = (phone.inner().clone(), sessions.inner().clone());
	// Held over the spawn, so the task cannot look itself up before it is in.
	let mut open = sessions.lock();
	let task = tauri::async_runtime::spawn(async move {
		let ended = |on: &Channel<InvokeResponseBody>| {
			let _ = on.send(InvokeResponseBody::Raw(Vec::new()));
		};
		let (mut conn, ready) = match phone.connect(&host_id).await {
			Ok(signed_in) => signed_in,
			Err(e) => {
				locked(&app, e);
				return ended(&on);
			}
		};
		if let Some(entry) = all.lock().get_mut(&id) {
			entry.0 = Some((conn.sender(), conn.proofs()));
		} else {
			// Closed while it signed in.
			return;
		}
		let mut first = vec![0u8];
		first.extend_from_slice(ready.to_string().as_bytes());
		let _ = on.send(InvokeResponseBody::Raw(first));
		while let Some(Ok(message)) = conn.recv().await {
			if on.send(InvokeResponseBody::Raw(message)).is_err() {
				break;
			}
		}
		all.lock().remove(&id);
		ended(&on);
	});
	open.insert(id, (None, task));
	id
}

/// One whole message into a session, its type byte first.
#[tauri::command]
async fn locus_send(
	sessions: State<'_, Arc<Sessions>>,
	conn: u32,
	data: Vec<u8>,
) -> Result<(), Error> {
	let sender = sessions.lock().get(&conn).and_then(|(s, _)| s.as_ref().map(|s| s.0.clone()));
	match sender {
		Some(s) => s.send(data).await.map_err(Error::from),
		None => Err(locus_client::Error::Unreachable("session ended".into()).into()),
	}
}

/// The per-use key's signature over a `lease.challenge` nonce, bound to this
/// session (ADR-0145): base64 in, base64 out, for `lease.open`.
#[tauri::command]
async fn locus_lease_proof(
	app: AppHandle,
	phone: State<'_, Arc<Phone>>,
	sessions: State<'_, Arc<Sessions>>,
	conn: u32,
	nonce: String,
) -> Result<String, Error> {
	use base64::Engine;
	let b64 = base64::engine::general_purpose::STANDARD;
	// The host's nonces are 32 bytes: nothing else is signed.
	let nonce = b64
		.decode(nonce)
		.ok()
		.filter(|n| n.len() == 32)
		.ok_or_else(|| Error::new("InvalidInput", "not a nonce"))?;
	let proofs = sessions.lock().get(&conn).and_then(|(s, _)| s.as_ref().map(|s| s.1.clone()));
	let Some(proofs) = proofs else {
		return Err(locus_client::Error::Unreachable("session ended".into()).into());
	};
	let sig = phone.lease_proof(&proofs, &nonce).await.map_err(|e| locked(&app, e))?;
	Ok(b64.encode(sig))
}

/// Signs what the human confirmed (ADR-0148): the host's 32-byte nonce and the
/// summary it wrote, as shown.
#[tauri::command]
async fn locus_confirm_proof(
	app: AppHandle,
	phone: State<'_, Arc<Phone>>,
	sessions: State<'_, Arc<Sessions>>,
	conn: u32,
	nonce: String,
	summary: String,
) -> Result<String, Error> {
	use base64::Engine;
	let b64 = base64::engine::general_purpose::STANDARD;
	let nonce = b64
		.decode(nonce)
		.ok()
		.filter(|n| n.len() == 32)
		.ok_or_else(|| Error::new("InvalidInput", "not a nonce"))?;
	if summary.is_empty() || summary.len() > 4096 {
		return Err(Error::new("InvalidInput", "not a summary"));
	}
	let proofs = sessions.lock().get(&conn).and_then(|(s, _)| s.as_ref().map(|s| s.1.clone()));
	let Some(proofs) = proofs else {
		return Err(locus_client::Error::Unreachable("session ended".into()).into());
	};
	let sig = phone.confirm_proof(&proofs, &nonce, &summary).await.map_err(|e| locked(&app, e))?;
	Ok(b64.encode(sig))
}

#[tauri::command]
fn locus_close(sessions: State<'_, Arc<Sessions>>, conn: u32) {
	if let Some((_, task)) = sessions.lock().remove(&conn) {
		// Dropping the task's `Conn` closes the socket.
		task.abort();
	}
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
	let builder = tauri::Builder::default().plugin(tauri_plugin_deep_link::init());
	#[cfg(mobile)]
	let builder = builder.plugin(tauri_plugin_barcode_scanner::init());
	#[cfg(target_os = "android")]
	let builder = builder.plugin(keystore::init());
	let built = builder
		.setup(|app| {
			let dir = app.path().app_data_dir()?;
			app.manage(Arc::new(Phone::open(&dir)?));
			app.manage(Arc::new(Sessions::default()));
			Ok(())
		})
		.on_page_load(|webview, load| {
			if load.event() == PageLoadEvent::Started {
				webview.state::<Arc<Sessions>>().drop_all();
			}
		})
		.invoke_handler(tauri::generate_handler![
			locus_unlock,
			locus_lock,
			locus_hosts,
			locus_fingerprint,
			locus_pair,
			locus_lease_proof,
			locus_confirm_proof,
			locus_cancel_pair,
			locus_forget,
			locus_open,
			locus_send,
			locus_close
		])
		.run(tauri::generate_context!());
	if let Err(e) = built {
		eprintln!("locus: {e}");
		std::process::exit(1);
	}
}
