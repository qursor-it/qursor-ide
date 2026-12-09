//! Locus (F52): the screens are the WebView's; Rust keeps the hosts and keys
//! (`phone`) and carries each session, so the WebView's `@factorai/core-client`
//! sees one socket per host.

pub mod phone;

use std::collections::HashMap;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use phone::{Error, PairedHost, Phone};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::{Channel, InvokeResponseBody};
use tauri::{Manager, State};

type Open = (Option<locus_client::Sender>, JoinHandle<()>);

/// The sessions the WebView opened, by the id `locus_open` gave it.
#[derive(Default)]
struct Sessions {
	next: AtomicU32,
	/// The sender is `None` until the session signed in.
	open: Mutex<HashMap<u32, Open>>,
}

impl Sessions {
	fn lock(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Open>> {
		self.open.lock().unwrap_or_else(|p| p.into_inner())
	}
}

#[tauri::command]
fn locus_hosts(phone: State<'_, Arc<Phone>>) -> Vec<PairedHost> {
	phone.hosts()
}

#[tauri::command]
fn locus_fingerprint(phone: State<'_, Arc<Phone>>) -> Result<String, Error> {
	phone.fingerprint()
}

#[tauri::command]
async fn locus_pair(
	phone: State<'_, Arc<Phone>>,
	link: String,
	device_name: String,
) -> Result<PairedHost, Error> {
	phone.pair(&link, &device_name).await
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
		let Ok((mut conn, ready)) = phone.connect(&host_id).await else { return ended(&on) };
		if let Some(entry) = all.lock().get_mut(&id) {
			entry.0 = Some(conn.sender());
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
	let sender = sessions.lock().get(&conn).and_then(|(s, _)| s.clone());
	match sender {
		Some(s) => s.send(data).await.map_err(Error::from),
		None => Err(locus_client::Error::Unreachable("session ended".into()).into()),
	}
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
	let built = tauri::Builder::default()
		.setup(|app| {
			let dir = app.path().app_data_dir()?;
			app.manage(Arc::new(Phone::open(&dir)?));
			app.manage(Arc::new(Sessions::default()));
			Ok(())
		})
		.invoke_handler(tauri::generate_handler![
			locus_hosts,
			locus_fingerprint,
			locus_pair,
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
