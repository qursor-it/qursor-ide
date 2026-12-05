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
		// Typed, then computed by the shell: the echo of the line alone cannot match.
		let line = frame::encode(Op::Input, slot, b"echo HERDR-$((40+2))\r");
		ws.send(Message::Binary(line.into())).await.unwrap();
		assert!(read_until(&mut ws, slot, "HERDR-42").await, "no output through herdr");

		let herdr = Herdr::connect(connect_cmd(&bin)).unwrap();
		let live = live_with_label(&herdr);
		assert_eq!(live.len(), 1, "one labelled terminal: {live:?}");
		let address = live[0]["address"].as_str().unwrap().to_string();

		request(&mut ws, 2, "core.shutdown", json!({"keepTerminals": true})).await;
		tokio::time::timeout(Duration::from_secs(5), server.exited).await.unwrap().unwrap();
		let after = herdr.call("terminal.get", json!({"terminal": address})).unwrap();
		assert_eq!(after["state"], "live", "the shell ended with the core: {after}");

		herdr.call("terminal.kill", json!({"terminal": address})).unwrap();
	});
}
