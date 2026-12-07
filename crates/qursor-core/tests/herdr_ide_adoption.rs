//! A Claude session's IDE bridge comes back when a new core adopts its agent
//! (ADR-0131, P1(e)): same port, same token, lockfile written again.
//!
//! Each core is its own process, as on a server: in one process the first
//! core's listener outlives its kept shutdown and holds the port. Needs
//! `QURSOR_HERDR_BIN`, like `herdr_integration`; without it the test passes.
#![cfg(unix)]

use std::io::{BufRead, BufReader};
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use qursor_core::services::herdr::{Herdr, IDE_LABEL};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Ws = WebSocketStream<TcpStream>;

fn connect_cmd(bin: &Path) -> Command {
	let mut c = Command::new(bin);
	c.arg("connect");
	c
}

/// A core on herdr, as `qursor-core --service` runs on a server; returns once it listens.
fn start_core(data: &Path, herdr: &Path) -> Child {
	let mut child = Command::new(env!("CARGO_BIN_EXE_qursor-core"))
		.args(["--data-dir"])
		.arg(data)
		.args(["--service", "--port", "0", "--herdr"])
		.arg(herdr)
		.stdin(Stdio::null())
		.stdout(Stdio::piped())
		.spawn()
		.expect("the core starts");
	let mut line = String::new();
	BufReader::new(child.stdout.take().unwrap()).read_line(&mut line).unwrap();
	assert!(line.contains("\"ready\":true"), "not ready: {line}");
	child
}

async fn client(data: &Path) -> Ws {
	let record: Value =
		serde_json::from_slice(&std::fs::read(data.join("core").join("core.json")).unwrap())
			.unwrap();
	let port = record["port"].as_u64().unwrap();
	let stream = TcpStream::connect(("127.0.0.1", port as u16)).await.unwrap();
	let url = format!("ws://127.0.0.1:{port}/");
	let (mut ws, _) = tokio_tungstenite::client_async(url.as_str(), stream).await.unwrap();
	let hello = json!({"type":"hello","secret":record["secret"],"clientId":"h","clientType":"cli",
		"protocolVersion":1,"appVersion":"test","capabilities":[]});
	ws.send(Message::Text(hello.to_string().into())).await.unwrap();
	ws
}

async fn request(ws: &mut Ws, id: u64, method: &str, params: Value) -> Value {
	let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
	ws.send(Message::Text(msg.to_string().into())).await.unwrap();
	loop {
		let frame = tokio::time::timeout(Duration::from_secs(10), ws.next()).await;
		let Ok(Some(Ok(Message::Text(t)))) = frame else { continue };
		let v: Value = serde_json::from_str(&t).unwrap();
		if v["requestId"] == id {
			assert_eq!(v["type"], "response", "{v}");
			return v["result"].clone();
		}
	}
}

fn find_file(dir: &Path, name: &str) -> Option<PathBuf> {
	for entry in std::fs::read_dir(dir).ok()?.flatten() {
		let path = entry.path();
		if path.is_dir() {
			if let Some(found) = find_file(&path, name) {
				return Some(found);
			}
		} else if entry.file_name() == name {
			return Some(path);
		}
	}
	None
}

#[test]
fn an_adopted_claude_finds_its_ide_bridge_where_it_was() {
	let Some(bin) = std::env::var_os("QURSOR_HERDR_BIN").map(PathBuf::from).filter(|p| p.is_file())
	else {
		eprintln!("skipped: set QURSOR_HERDR_BIN to the pinned herdr-core");
		return;
	};
	let home = tempfile::TempDir::new().unwrap();
	// One test in this binary, so no other thread reads the environment.
	for var in ["XDG_RUNTIME_DIR", "XDG_STATE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"] {
		let dir = home.path().join(var);
		std::fs::create_dir_all(&dir).unwrap();
		std::env::set_var(var, dir);
	}
	struct Stop(PathBuf, Vec<Child>);
	impl Drop for Stop {
		fn drop(&mut self) {
			for child in &mut self.1 {
				let _ = child.kill();
			}
			if let Ok(herdr) = Herdr::connect(connect_cmd(&self.0)) {
				let _ = herdr.call("server.stop", json!({}));
			}
		}
	}
	let mut stop = Stop(bin.clone(), Vec::new());
	let data = tempfile::TempDir::new().unwrap();
	{
		use qursor_core::models::SettingKey;
		use qursor_core::services::{profiles, settings};
		use std::os::unix::fs::PermissionsExt;
		// A `claude` that waits: the binary is not under test, its bridge is.
		let claude = data.path().join("claude");
		std::fs::write(&claude, "#!/bin/sh\nwhile read -r l; do echo \"$l\"; done\n").unwrap();
		std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
		let db = qursor_core::db::Db::open(data.path()).unwrap();
		let path = claude.to_string_lossy().into_owned();
		db.with(|c| settings::set(c, SettingKey::ClaudeBinaryPath, Some(&path))).unwrap();
		profiles::ensure_default(&db, &data.path().join("claude-store")).unwrap();
	}
	let rt = tokio::runtime::Runtime::new().unwrap();
	rt.block_on(async {
		// Kept in `stop` at once, so a failure below leaves no core behind.
		stop.1.push(start_core(data.path(), &bin));
		let mut ws = client(data.path()).await;
		let project = request(&mut ws, 1, "project.add", json!({"path": data.path()})).await;
		let project_id = project["id"].as_str().unwrap().to_string();
		let session = request(
			&mut ws,
			2,
			"session.start",
			json!({"projectId": project_id, "agent": "claude"}),
		)
		.await;
		let opts = json!({"sessionId": session, "projectId": project_id, "cwd": data.path(),
			"cols": 80, "rows": 24, "agent": "claude", "clientKey": "tab"});
		request(&mut ws, 3, "terminal.spawn", opts).await;

		let herdr = Herdr::connect(connect_cmd(&bin)).unwrap();
		let list = herdr.call("terminal.list", json!({})).unwrap();
		let bridge = list["terminals"]
			.as_array()
			.unwrap()
			.iter()
			.find_map(|t| t["labels"][IDE_LABEL].as_str())
			.expect("the agent's bridge is in its label")
			.to_string();
		let (port, token) = bridge.split_once(':').unwrap();
		let port: u16 = port.parse().unwrap();
		let lock_name = format!("{port}.lock");
		let lock = find_file(data.path(), &lock_name).expect("the bridge's lockfile");
		assert!(std::fs::read_to_string(&lock).unwrap().contains(token));

		request(&mut ws, 4, "core.shutdown", json!({"keepTerminals": true})).await;
		drop(ws);
		assert!(stop.1[0].wait().unwrap().success());
		// Gone as after a crash or the desktop's startup sweep: only adoption brings it back.
		let _ = std::fs::remove_file(&lock);
		assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err(), "port still held");

		stop.1.push(start_core(data.path(), &bin));
		let again = find_file(data.path(), &lock_name).expect("the lockfile is written again");
		assert_eq!(again, lock, "in another config directory than Claude's");
		assert!(std::fs::read_to_string(&again).unwrap().contains(token), "another token");
		assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_ok(), "nothing on {port}");
	});
}
