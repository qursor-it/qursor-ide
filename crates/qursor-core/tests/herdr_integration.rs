//! herdr-core as the terminal backend of a server's core (ADR-0131, B1).
//!
//! Needs the pinned binary: `QURSOR_HERDR_BIN=/path/to/herdr-core cargo test
//! --test herdr_integration`. Without it the test says so and passes, as the
//! sshd tests do without sshd. herdr runs in a throwaway runtime and state
//! folder, never the user's.
#![cfg(unix)]

use std::path::PathBuf;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use qursor_core::protocol::frame::{self, Op};
use qursor_core::server::{self, Config, Service};
use qursor_core::services::herdr::{Herdr, PROJECT_LABEL};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Ws = WebSocketStream<TcpStream>;
const LONG: Duration = Duration::from_secs(600);

fn herdr_bin() -> Option<PathBuf> {
	std::env::var_os("QURSOR_HERDR_BIN").map(PathBuf::from).filter(|p| p.is_file())
}

fn connect_cmd(bin: &PathBuf) -> std::process::Command {
	let mut c = std::process::Command::new(bin);
	c.arg("connect");
	c
}

async fn client(server: &server::Server) -> Ws {
	let stream = TcpStream::connect(("127.0.0.1", server.port)).await.unwrap();
	let url = format!("ws://127.0.0.1:{}/", server.port);
	let (mut ws, _) = tokio_tungstenite::client_async(url.as_str(), stream).await.unwrap();
	let hello = json!({"type":"hello","secret":server.secret,"clientId":"h","clientType":"cli",
		"protocolVersion":1,"appVersion":"test","capabilities":[]});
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

async fn request(ws: &mut Ws, id: u64, method: &str, params: Value) -> Value {
	let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
	ws.send(Message::Text(msg.to_string().into())).await.unwrap();
	loop {
		let v = next_json(ws).await;
		if v["requestId"] == id {
			assert_eq!(v["type"], "response", "{v}");
			return v["result"].clone();
		}
	}
}

async fn read_until(ws: &mut Ws, slot: u16, needle: &str) -> bool {
	let deadline = Instant::now() + Duration::from_secs(10);
	let mut seen = String::new();
	while Instant::now() < deadline {
		let left = deadline - Instant::now();
		if let Ok(Some(Ok(Message::Binary(b)))) = tokio::time::timeout(left, ws.next()).await {
			let (op, s, payload) = frame::decode(&b).unwrap();
			if op == Op::Output && s == slot {
				seen.push_str(&String::from_utf8_lossy(payload));
				if seen.contains(needle) {
					return true;
				}
			}
		}
	}
	false
}

fn find_file(dir: &std::path::Path, name: &str) -> Option<PathBuf> {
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

fn live_with_label(herdr: &Herdr) -> Vec<Value> {
	let list = herdr.call("terminal.list", json!({})).unwrap();
	list["terminals"]
		.as_array()
		.unwrap()
		.iter()
		.filter(|t| t["state"] == "live" && t["labels"][PROJECT_LABEL] == "p")
		.cloned()
		.collect()
}

#[test]
fn a_herdr_terminal_streams_and_outlives_a_kept_shutdown() {
	let Some(bin) = herdr_bin() else {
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
	// Stops this herdr and its programs however the test ends, failures too.
	struct StopHerdr(PathBuf);
	impl Drop for StopHerdr {
		fn drop(&mut self) {
			if let Ok(herdr) = Herdr::connect(connect_cmd(&self.0)) {
				let _ = herdr.call("server.stop", json!({}));
			}
		}
	}
	let _stop = StopHerdr(bin.clone());
	let data = tempfile::TempDir::new().unwrap();
	// A `claude` that echoes, for a host's agent tab (ADR-0136): the binary is not under test.
	let claude = data.path().join("claude");
	{
		use qursor_core::models::SettingKey;
		use qursor_core::services::{profiles, settings};
		use std::os::unix::fs::PermissionsExt;
		std::fs::write(&claude, "#!/bin/sh\nwhile read -r l; do echo \"AGENT-$l\"; done\n")
			.unwrap();
		std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
		let db = qursor_core::db::Db::open(data.path()).unwrap();
		let path = claude.to_string_lossy().into_owned();
		db.with(|c| settings::set(c, SettingKey::ClaudeBinaryPath, Some(&path))).unwrap();
		profiles::ensure_default(&db, &data.path().join("claude-store")).unwrap();
	}
	let rt = tokio::runtime::Runtime::new().unwrap();
	rt.block_on(async {
		let config = Config {
			data_dir: data.path().to_path_buf(),
			grace: LONG,
			idle_exit: LONG,
			parent_pid: None,
			service: Some(Service { port: 0, herdr: Some(bin.clone()) }),
		};
		let server = server::start(config).await.expect("a service on herdr starts");
		let mut ws = client(&server).await;
		let opts =
			json!({"clientKey":"shell:h","projectId":"p","cwd":data.path(),"cols":100,"rows":30});
		let r = request(&mut ws, 1, "shell.spawn", opts).await;
		let slot = r["slot"].as_u64().unwrap() as u16;
		let first_id = r["id"].as_str().unwrap().to_string();
		// Typed, then computed by the shell: the echo of the line alone cannot match.
		let line = frame::encode(Op::Input, slot, b"echo HERDR-$((40+2))\r");
		ws.send(Message::Binary(line.into())).await.unwrap();
		assert!(read_until(&mut ws, slot, "HERDR-42").await, "no output through herdr");

		// A host's agent tab: started with the tab's key, found by it after the restart.
		let project = request(&mut ws, 10, "project.add", json!({"path": data.path()})).await;
		let project_id = project["id"].as_str().unwrap().to_string();
		let session = request(
			&mut ws,
			11,
			"session.start",
			json!({"projectId": project_id, "agent": "claude"}),
		)
		.await;
		let opts = json!({"sessionId": session, "projectId": project_id, "cwd": data.path(),
			"cols": 80, "rows": 24, "agent": "claude", "clientKey": "host-tab:h"});
		let agent = request(&mut ws, 12, "terminal.spawn", opts).await;
		let agent_id = agent["id"].as_str().unwrap().to_string();

		let herdr = Herdr::connect(connect_cmd(&bin)).unwrap();
		let live = live_with_label(&herdr);
		assert_eq!(live.len(), 1, "one terminal labelled with the shell's project: {live:?}");
		let address = live[0]["address"].as_str().unwrap().to_string();
		// The agent's IDE bridge, named in its label: the lockfile Claude read.
		let list = herdr.call("terminal.list", json!({})).unwrap();
		let bridge = list["terminals"]
			.as_array()
			.unwrap()
			.iter()
			.find_map(|t| t["labels"]["qursor.ide"].as_str())
			.expect("the agent has an IDE bridge label")
			.to_string();
		let (port, token) = bridge.split_once(':').unwrap();
		let lock_name = format!("{port}.lock");
		let lock = find_file(data.path(), &lock_name).expect("the bridge's lockfile");
		assert!(std::fs::read_to_string(&lock).unwrap().contains(token));

		request(&mut ws, 2, "core.shutdown", json!({"keepTerminals": true})).await;
		tokio::time::timeout(Duration::from_secs(5), server.exited).await.unwrap().unwrap();
		let after = herdr.call("terminal.get", json!({"terminal": address})).unwrap();
		assert_eq!(after["state"], "live", "the shell ended with the core: {after}");

		// A new core on the same folder adopts it: same program, screen intact.
		let config = Config {
			data_dir: data.path().to_path_buf(),
			grace: LONG,
			idle_exit: LONG,
			parent_pid: None,
			service: Some(Service { port: 0, herdr: Some(bin.clone()) }),
		};
		let server = server::start(config).await.expect("the second core starts");
		let mut ws = client(&server).await;
		let list = request(&mut ws, 3, "terminal.list", json!({})).await;
		let list = list.as_array().unwrap();
		assert_eq!(list.len(), 2, "{list:?}");
		let adopted = list.iter().find(|t| t["kind"] == "agent").expect("the agent was adopted");
		assert_eq!(
			(adopted["clientKey"].as_str(), adopted["sessionId"].as_str(), adopted["id"].as_str()),
			(Some("host-tab:h"), session.as_str(), Some(agent_id.as_str())),
			"{adopted}"
		);
		let shell = list.iter().find(|t| t["kind"] == "shell").expect("the shell was adopted");
		assert_eq!(shell["clientKey"].as_str(), Some("shell:h"));
		let id = shell["id"].as_str().unwrap().to_string();
		// A client that was attached re-attaches by id after the restart (F51).
		assert_eq!(id, first_id, "the adopted terminal changed its id");
		let (slot, screen) = attach_with_snapshot(&mut ws, 4, &id).await;
		assert!(screen.contains("HERDR-42"), "the adopted screen lost the output: {screen:?}");
		let line = frame::encode(Op::Input, slot, b"echo AGAIN-$((6*7))\r");
		ws.send(Message::Binary(line.into())).await.unwrap();
		assert!(read_until(&mut ws, slot, "AGAIN-42").await, "the adopted shell does not answer");

		// A job that ignores SIGHUP, as one started under nohup does: herdr's own
		// kill stops at the shell, and the core ends the rest of its session (#27).
		// The pid is read after `-42`, which the echoed command line does not hold.
		let job = frame::encode(
			Op::Input,
			slot,
			b"(trap '' HUP; exec sleep 8888) & echo JOB-$!-$((6*7))\r",
		);
		ws.send(Message::Binary(job.into())).await.unwrap();
		let out = read_text(&mut ws, slot, "-42").await;
		let job: i32 = out
			.rsplit("JOB-")
			.next()
			.and_then(|s| s.split("-42").next())
			.and_then(|s| s.trim().parse().ok())
			.unwrap_or_else(|| panic!("no job pid in {out:?}"));

		// Killing it through the core ends the program in herdr.
		request(&mut ws, 5, "terminal.kill", json!({"id": id})).await;
		let deadline = Instant::now() + Duration::from_secs(10);
		loop {
			let t = herdr.call("terminal.get", json!({"terminal": address})).unwrap();
			if t["state"] != "live" {
				break;
			}
			assert!(Instant::now() < deadline, "still live after a kill: {t}");
			tokio::time::sleep(Duration::from_millis(100)).await;
		}
		// The session sweep is Linux only, where herdr serves (ADR-0131).
		#[cfg(target_os = "linux")]
		// SAFETY: signal 0 only checks that the pid exists.
		while unsafe { libc::kill(job, 0) } == 0 {
			assert!(Instant::now() < deadline, "the job {job} outlived its terminal");
			tokio::time::sleep(Duration::from_millis(100)).await;
		}
		#[cfg(not(target_os = "linux"))]
		let _ = job;
	});
}

/// The slot's output until `needle`, as text.
async fn read_text(ws: &mut Ws, slot: u16, needle: &str) -> String {
	let deadline = Instant::now() + Duration::from_secs(10);
	let mut seen = String::new();
	while Instant::now() < deadline && !seen.contains(needle) {
		let left = deadline - Instant::now();
		if let Ok(Some(Ok(Message::Binary(b)))) = tokio::time::timeout(left, ws.next()).await {
			let (op, s, payload) = frame::decode(&b).unwrap();
			if op == Op::Output && s == slot {
				seen.push_str(&String::from_utf8_lossy(payload));
			}
		}
	}
	seen
}

/// `terminal.attach` with a snapshot: the slot, and the snapshot and output text.
async fn attach_with_snapshot(ws: &mut Ws, id: u64, terminal_id: &str) -> (u16, String) {
	let params = json!({"terminalId": terminal_id, "snapshot": true});
	let msg = json!({"type":"request","requestId":id,"method":"terminal.attach","params":params});
	ws.send(Message::Text(msg.to_string().into())).await.unwrap();
	let (mut slot, mut screen) = (None, String::new());
	let deadline = Instant::now() + Duration::from_secs(10);
	while Instant::now() < deadline && !(slot.is_some() && screen.contains("HERDR-42")) {
		match tokio::time::timeout(Duration::from_secs(2), ws.next()).await {
			Ok(Some(Ok(Message::Binary(b)))) => {
				let (op, _, payload) = frame::decode(&b).unwrap();
				if matches!(op, Op::SnapshotData | Op::Output) {
					screen.push_str(&String::from_utf8_lossy(payload));
				}
			}
			Ok(Some(Ok(Message::Text(t)))) => {
				let v: Value = serde_json::from_str(&t).unwrap();
				if v["requestId"] == id {
					assert_eq!(v["type"], "response", "{v}");
					slot = v["result"]["slot"].as_u64().map(|s| s as u16);
				}
			}
			_ => {}
		}
	}
	(slot.expect("no attach response"), screen)
}
