//! The core's WebSocket server, in-process on a random port
//! (docs/superpowers/specs/2026-11-26-local-core-design.md §1, §3, §4).

use std::num::NonZeroU16;
use std::time::{Duration, Instant};

use futures_util::{SinkExt, StreamExt};
use qursor_core::protocol::frame::{self, Op};
use qursor_core::server::{self, Config, Server};
use qursor_core::services::screen::SNAPSHOT_MAX;
use qursor_core::test_support::{runtime, spawn_lock};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::WebSocketStream;

type Ws = WebSocketStream<TcpStream>;

/// Long enough that no test but the grace ones sees the core leave.
const NO_GRACE: Duration = Duration::from_secs(600);

async fn start(grace: Duration) -> (Server, tempfile::TempDir) {
	start_with(grace, NO_GRACE, None).await
}

async fn start_with(
	grace: Duration,
	idle_exit: Duration,
	parent_pid: Option<u32>,
) -> (Server, tempfile::TempDir) {
	let dir = tempfile::TempDir::new().unwrap();
	// The app creates and migrates the database; the core only opens it.
	qursor_core::db::Db::open(dir.path()).unwrap();
	let config =
		Config { data_dir: dir.path().to_path_buf(), grace, idle_exit, parent_pid, service: None };
	let server = server::start(config).await.expect("server starts");
	(server, dir)
}

async fn connect(port: u16) -> Ws {
	let stream = TcpStream::connect(("127.0.0.1", port)).await.unwrap();
	let req = format!("ws://127.0.0.1:{port}/").into_client_request().unwrap();
	tokio_tungstenite::client_async(req, stream).await.expect("handshake").0
}

fn hello(secret: &str) -> Message {
	hello_as(secret, "cli")
}

fn hello_as(secret: &str, client_type: &str) -> Message {
	Message::Text(
		json!({"type":"hello","secret":secret,"clientId":"t","clientType":client_type,
			"protocolVersion":1,"appVersion":"test","capabilities":[]})
		.to_string()
		.into(),
	)
}

/// A client past the handshake.
async fn client(server: &Server) -> Ws {
	client_as(server, "cli").await
}

async fn client_as(server: &Server, client_type: &str) -> Ws {
	let mut ws = connect(server.port).await;
	ws.send(hello_as(&server.secret, client_type)).await.unwrap();
	let info = next_json(&mut ws).await;
	assert_eq!(info["type"], "server_info", "{info}");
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

/// The reply to one request: a `response` or an `rpc_error`.
async fn reply(ws: &mut Ws, id: u64, method: &str, params: Value) -> Value {
	let msg = json!({"type":"request","requestId":id,"method":method,"params":params});
	ws.send(Message::Text(msg.to_string().into())).await.unwrap();
	loop {
		let v = next_json(ws).await;
		if v["requestId"] == id {
			return v;
		}
	}
}

async fn request(ws: &mut Ws, id: u64, method: &str, params: Value) -> Value {
	let v = reply(ws, id, method, params).await;
	assert_eq!(v["type"], "response", "{v}");
	v["result"].clone()
}

async fn spawn_shell(ws: &mut Ws, cwd: &std::path::Path) -> (String, u16) {
	let opts = json!({"clientKey":"shell:t","projectId":"p1","cwd":cwd,"cols":120,"rows":30});
	let r = request(ws, 1, "shell.spawn", opts).await;
	(r["id"].as_str().unwrap().to_string(), r["slot"].as_u64().unwrap() as u16)
}

async fn type_line(ws: &mut Ws, slot: u16, line: &str) {
	let bytes = frame::encode(Op::Input, slot, format!("{line}\r").as_bytes());
	ws.send(Message::Binary(bytes.into())).await.unwrap();
}

/// Output on `slot` until `pred` matches what has arrived, or `limit` passes.
async fn read_until(
	ws: &mut Ws,
	slot: u16,
	limit: Duration,
	pred: impl Fn(&str) -> bool,
) -> String {
	let deadline = Instant::now() + limit;
	let mut seen = String::new();
	while Instant::now() < deadline {
		let left = deadline - Instant::now();
		if let Ok(Some(Ok(Message::Binary(b)))) = tokio::time::timeout(left, ws.next()).await {
			let (op, s, payload) = frame::decode(&b).unwrap();
			if op == Op::Output && s == slot {
				seen.push_str(&String::from_utf8_lossy(payload));
				if pred(&seen) {
					return seen;
				}
			}
		}
	}
	panic!("never matched; output was {seen:?}");
}

/// `terminal.attach` with a snapshot: the slot, the snapshot, and the output
/// that arrived before the response. Asserts the frames came as `SnapshotBegin`,
/// `SnapshotData`, `SnapshotEnd`, then only `Output`.
async fn attach_with_snapshot(ws: &mut Ws, id: u64, terminal_id: &str) -> (u16, Vec<u8>, Vec<u8>) {
	let params = json!({"terminalId":terminal_id,"snapshot":true});
	let msg = json!({"type":"request","requestId":id,"method":"terminal.attach","params":params});
	ws.send(Message::Text(msg.to_string().into())).await.unwrap();
	let (mut ops, mut slots, mut snapshot, mut live) = (vec![], vec![], vec![], vec![]);
	loop {
		match tokio::time::timeout(Duration::from_secs(10), ws.next()).await {
			Ok(Some(Ok(Message::Binary(b)))) => {
				let (op, slot, payload) = frame::decode(&b).unwrap();
				match op {
					Op::SnapshotData => snapshot.extend_from_slice(payload),
					Op::Output => live.extend_from_slice(payload),
					_ => {}
				}
				ops.push(op);
				slots.push(slot);
			}
			Ok(Some(Ok(Message::Text(t)))) => {
				let v: Value = serde_json::from_str(&t).unwrap();
				if v["requestId"] != id {
					continue;
				}
				assert_eq!(v["type"], "response", "{v}");
				let slot = v["result"]["slot"].as_u64().unwrap() as u16;
				assert!(slots.iter().all(|s| *s == slot), "{slots:?}");
				ops.dedup();
				assert_eq!(ops[..3], [Op::SnapshotBegin, Op::SnapshotData, Op::SnapshotEnd]);
				assert!(ops[3..].iter().all(|op| *op == Op::Output), "{ops:?}");
				return (slot, snapshot, live);
			}
			Ok(Some(Ok(_))) => {}
			other => panic!("no attach response: {other:?}"),
		}
	}
}

/// What a 120x30 terminal shows after `bytes`, history included, as plain text.
fn plain_text(bytes: &[u8]) -> String {
	use vt100::capture::{BasicFormattedCaptureRange, BasicFormattedCaptureState, RowContents};
	/// Every row that scrolls off, so no history is ever dropped.
	#[derive(Default)]
	struct Rows(String, BasicFormattedCaptureState);
	impl vt100::Callbacks for Rows {
		fn on_scroll(&mut self, row: RowContents<'_>, _alternate: bool) {
			row.write_formatted_basic(&mut self.0, &mut self.1).unwrap();
		}
	}
	let (rows, cols) = (NonZeroU16::new(30).unwrap(), NonZeroU16::new(120).unwrap());
	let mut parser = vt100::Parser::new_with_callbacks(rows, cols, 0, Rows::default());
	parser.process(bytes);
	let Rows(mut text, mut state) = std::mem::take(parser.callbacks_mut());
	let full = BasicFormattedCaptureRange::Full(&mut state);
	parser.screen().write_contents_formatted_basic(&mut text, full).unwrap();
	vt100::capture::basic_formatted_to_plain(&text).collect()
}

/// Closed by the server: a close frame, an error or the end of the stream, and
/// never a `server_info`.
async fn assert_closed_without_info(ws: &mut Ws) {
	loop {
		match tokio::time::timeout(Duration::from_secs(5), ws.next()).await {
			Ok(Some(Ok(Message::Text(t)))) => panic!("unexpected text {t}"),
			Ok(Some(Ok(Message::Close(_)))) | Ok(Some(Err(_))) | Ok(None) => return,
			Ok(Some(Ok(_))) => continue,
			Err(_) => panic!("connection still open"),
		}
	}
}

async fn shutdown(ws: &mut Ws, server: Server) {
	request(ws, 99, "core.shutdown", json!({"keepTerminals":false})).await;
	tokio::time::timeout(Duration::from_secs(5), server.exited).await.unwrap().unwrap();
}

/// Numbered lines 1 to 50000 as fast as the shell prints them.
#[cfg(windows)]
const COUNT: &str = "cmd /c \"for /L %i in (1,1,50000) do @echo %i\"";
#[cfg(not(windows))]
const COUNT: &str = "seq 50000";

#[cfg(windows)]
const PRINT_PID: &str = "echo \"PID=$PID\"";
#[cfg(not(windows))]
const PRINT_PID: &str = "echo PID=$$";

fn pid_in(out: &str) -> Option<u32> {
	out.match_indices("PID=").find_map(|(i, _)| {
		let digits: String = out[i + 4..].chars().take_while(char::is_ascii_digit).collect();
		digits.parse().ok()
	})
}

#[test]
fn rejects_wrong_secret() {
	runtime().block_on(async {
		let (server, _dir) = start(NO_GRACE).await;
		let mut ws = connect(server.port).await;
		ws.send(hello("not-the-secret")).await.unwrap();
		assert_closed_without_info(&mut ws).await;
	});
}

#[test]
fn rejects_non_hello_first_frame() {
	runtime().block_on(async {
		let (server, _dir) = start(NO_GRACE).await;
		let mut ws = connect(server.port).await;
		ws.send(Message::Text(r#"{"type":"ping"}"#.into())).await.unwrap();
		assert_closed_without_info(&mut ws).await;
	});
}

#[test]
fn rejects_a_foreign_origin() {
	runtime().block_on(async {
		let (server, _dir) = start(NO_GRACE).await;
		let stream = TcpStream::connect(("127.0.0.1", server.port)).await.unwrap();
		let mut req = format!("ws://127.0.0.1:{}/", server.port).into_client_request().unwrap();
		req.headers_mut().insert("Origin", "https://evil.example".parse().unwrap());
		assert!(tokio_tungstenite::client_async(req, stream).await.is_err());
	});
}

#[test]
fn spawn_echo_roundtrip() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut ws = client(&server).await;
		let (_id, slot) = spawn_shell(&mut ws, dir.path()).await;
		type_line(&mut ws, slot, "echo qx").await;
		read_until(&mut ws, slot, Duration::from_secs(5), |s| s.contains("qx")).await;
		shutdown(&mut ws, server).await;
	});
}

#[test]
fn output_only_to_attached() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut first = client(&server).await;
		let mut second = client(&server).await;
		let (_id, slot) = spawn_shell(&mut first, dir.path()).await;
		type_line(&mut first, slot, "echo qx").await;
		read_until(&mut first, slot, Duration::from_secs(5), |s| s.contains("qx")).await;
		let deadline = Instant::now() + Duration::from_millis(500);
		while Instant::now() < deadline {
			if let Ok(Some(Ok(m))) =
				tokio::time::timeout(deadline - Instant::now(), second.next()).await
			{
				assert!(!m.is_binary(), "the unattached client got terminal bytes");
			}
		}
		shutdown(&mut first, server).await;
	});
}

#[test]
fn attach_with_snapshot_returns_the_screen() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut first = client(&server).await;
		let (id, slot) = spawn_shell(&mut first, dir.path()).await;
		type_line(&mut first, slot, "echo hello").await;
		read_until(&mut first, slot, Duration::from_secs(5), |s| s.contains("hello")).await;
		let mut second = client(&server).await;
		let (_slot, snapshot, _live) = attach_with_snapshot(&mut second, 2, &id).await;
		let text = plain_text(&snapshot);
		assert!(text.contains("hello"), "{text:?}");
		shutdown(&mut second, server).await;
	});
}

#[test]
fn attach_with_snapshot_on_an_attached_terminal_is_refused() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut ws = client(&server).await;
		let (id, _slot) = spawn_shell(&mut ws, dir.path()).await;
		let params = json!({"terminalId":id,"snapshot":true});
		let err = reply(&mut ws, 2, "terminal.attach", params).await;
		assert_eq!(err["type"], "rpc_error");
		assert_eq!(err["error"]["kind"], "InvalidInput", "{err}");
		shutdown(&mut ws, server).await;
	});
}

#[test]
fn attach_with_snapshot_has_no_gap_or_duplicate_under_load() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut first = client(&server).await;
		let (id, slot) = spawn_shell(&mut first, dir.path()).await;
		// On screen, so the flusher emits every 16 ms rather than every 100.
		let shown = json!({"terminalId":id,"visible":true});
		request(&mut first, 2, "terminal.visibility", shown).await;
		type_line(&mut first, slot, COUNT).await;
		// Mid-run: lines out, many more to come. `first` is not read past here.
		read_until(&mut first, slot, Duration::from_secs(10), |s| s.contains("\n20000\r")).await;
		let mut second = client(&server).await;
		let (attached, mut bytes, live) = attach_with_snapshot(&mut second, 2, &id).await;
		bytes.extend(live);
		// Only the tail is searched: `read_until` rescans everything per frame.
		while !bytes[bytes.len().saturating_sub(4096)..].windows(7).any(|w| w == b"\n50000\r") {
			match tokio::time::timeout(Duration::from_secs(30), second.next()).await {
				Ok(Some(Ok(Message::Binary(b)))) => {
					let (op, s, payload) = frame::decode(&b).unwrap();
					assert_eq!((op, s), (Op::Output, attached));
					bytes.extend_from_slice(payload);
				}
				Ok(Some(Ok(_))) => {}
				other => panic!("output stopped before the last line: {other:?}"),
			}
		}

		let numbers: Vec<u32> = plain_text(&bytes)
			.lines()
			.map(str::trim)
			.filter(|l| !l.is_empty() && l.bytes().all(|b| b.is_ascii_digit()))
			.map(|l| l.parse().unwrap())
			.collect();
		assert!(numbers.len() > 1000, "{} numbers", numbers.len());
		assert_eq!(numbers.last(), Some(&50_000));
		let broken = numbers.windows(2).find(|w| w[1] != w[0] + 1);
		assert!(broken.is_none(), "not contiguous at {broken:?}");
		drop(first);
		shutdown(&mut second, server).await;
	});
}

/// P9: reattach with a full scrollback, timed from the request to the last
/// frame. Run by hand: `cargo test -p qursor-core --release --test core_ws -- --ignored --nocapture reattach_time`.
#[test]
#[ignore]
fn reattach_time_with_a_full_scrollback() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut first = client(&server).await;
		let (id, slot) = spawn_shell(&mut first, dir.path()).await;
		let shown = json!({"terminalId":id,"visible":true});
		request(&mut first, 2, "terminal.visibility", shown).await;
		type_line(&mut first, slot, COUNT).await;
		read_until(&mut first, slot, Duration::from_secs(60), |s| s.contains("\n50000\r")).await;
		let mut second = client(&server).await;
		let started = Instant::now();
		let (_slot, snapshot, _live) = attach_with_snapshot(&mut second, 2, &id).await;
		let took = started.elapsed();
		eprintln!("reattach: {took:?}, snapshot {} bytes", snapshot.len());
		assert!(took < Duration::from_millis(100), "{took:?}");
		drop(first);
		shutdown(&mut second, server).await;
	});
}

/// P9: the worst realistic snapshot, a 50×200 screen whose 5,000-row history is
/// full of 200-column lines with a foreground and a background colour on every
/// cell. Records its size, capped at `SNAPSHOT_MAX` (4 MiB, under the 8 MiB
/// `MAX_QUEUED`), and the attach time.
/// Run by hand: `cargo test -p qursor-core --release --test core_ws -- --ignored --nocapture colour_snapshot`.
#[test]
#[ignore]
fn colour_snapshot_with_a_full_history() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut text = String::new();
		for line in 0..6_000 {
			for col in 0..200 {
				let (fg, bg) = ((line + col) % 256, (col * 7 + line) % 256);
				let ch = (b'a' + (col % 26) as u8) as char;
				text.push_str(&format!("\x1b[38;5;{fg}m\x1b[48;5;{bg}m{ch}"));
			}
			text.push_str("\x1b[0m\r\n");
		}
		let file = dir.path().join("colour.txt");
		std::fs::write(&file, &text).unwrap();
		let mut first = client(&server).await;
		let opts =
			json!({"clientKey":"shell:t","projectId":"p1","cwd":dir.path(),"cols":200,"rows":50});
		let r = request(&mut first, 1, "shell.spawn", opts).await;
		let (id, slot) =
			(r["id"].as_str().unwrap().to_string(), r["slot"].as_u64().unwrap() as u16);
		let shown = json!({"terminalId":id,"visible":true});
		request(&mut first, 2, "terminal.visibility", shown).await;
		// The marker is split on the command line so its echo does not match.
		#[cfg(windows)]
		let print = format!("cmd /c type \"{}\"; echo ('SNAP' + 'DONE')", file.display());
		#[cfg(not(windows))]
		let print = format!("cat '{}'; echo SNAP''DONE", file.display());
		type_line(&mut first, slot, &print).await;
		// Only the tail is searched: the whole output is tens of MB.
		let deadline = Instant::now() + Duration::from_secs(300);
		let mut tail = String::new();
		while !tail.contains("SNAPDONE") {
			assert!(Instant::now() < deadline, "no marker");
			if let Ok(Some(Ok(Message::Binary(b)))) =
				tokio::time::timeout(Duration::from_secs(5), first.next()).await
			{
				let (op, s, payload) = frame::decode(&b).unwrap();
				if op == Op::Output && s == slot {
					tail.push_str(&String::from_utf8_lossy(payload));
					let keep = tail.char_indices().rev().nth(64).map_or(0, |(i, _)| i);
					tail.drain(..keep);
				}
			}
		}
		let mut second = client(&server).await;
		let started = Instant::now();
		let (_slot, snapshot, _live) = attach_with_snapshot(&mut second, 3, &id).await;
		let took = started.elapsed();
		let mib = snapshot.len() as f64 / (1024.0 * 1024.0);
		eprintln!("colour snapshot: {} bytes ({mib:.2} MiB), attach {took:?}", snapshot.len());
		assert!(snapshot.len() <= SNAPSHOT_MAX, "{} bytes", snapshot.len());
		drop(first);
		shutdown(&mut second, server).await;
	});
}

// Elsewhere only: on Windows the core outlives its clients (design §1).
#[cfg(not(windows))]
#[test]
fn last_client_grace_then_kill() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(Duration::from_millis(200)).await;
		let mut ws = client(&server).await;
		let (_id, slot) = spawn_shell(&mut ws, dir.path()).await;
		type_line(&mut ws, slot, PRINT_PID).await;
		let out = read_until(&mut ws, slot, Duration::from_secs(10), |s| pid_in(s).is_some()).await;
		let pid = pid_in(&out).unwrap();
		ws.close(None).await.unwrap();
		drop(ws);
		// The brief's 400 ms is 200 ms of grace plus `kill_all`'s own 500 ms
		// grace, which it cannot hold; a bound well clear of both instead.
		tokio::time::timeout(Duration::from_secs(3), server.exited)
			.await
			.expect("core left after the grace")
			.unwrap();
		assert!(!qursor_core::services::ide::lockfile::pid_is_alive(pid), "shell {pid} survived");
	});
}

#[test]
fn reconnect_within_grace_keeps_terminals() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(Duration::from_millis(1500)).await;
		let mut ws = client(&server).await;
		let (id, _slot) = spawn_shell(&mut ws, dir.path()).await;
		ws.close(None).await.unwrap();
		drop(ws);
		tokio::time::sleep(Duration::from_millis(300)).await;
		let mut ws = client(&server).await;
		// Past the first grace: a reconnect cancels it rather than racing it.
		tokio::time::sleep(Duration::from_millis(1500)).await;
		let list = request(&mut ws, 2, "terminal.list", Value::Null).await;
		assert!(list.as_array().unwrap().iter().any(|t| t["id"] == id.as_str()), "{list}");
		shutdown(&mut ws, server).await;
	});
}

#[cfg(not(windows))]
#[test]
fn parent_death_shuts_down() {
	runtime().block_on(async {
		let mut parent = std::process::Command::new("sleep").arg("30").spawn().unwrap();
		let (server, _dir) = start_with(NO_GRACE, NO_GRACE, Some(parent.id())).await;
		parent.kill().unwrap();
		parent.wait().unwrap();
		tokio::time::timeout(Duration::from_secs(5), server.exited).await.unwrap().unwrap();
	});
}

#[cfg(windows)]
#[test]
fn parent_death_keeps_live_terminals_on_windows() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let mut parent = std::process::Command::new("cmd").args(["/c", "exit"]).spawn().unwrap();
		parent.wait().unwrap();
		// A short idle exit too: the live shell, not a long wait, keeps the core up.
		let idle = Duration::from_millis(200);
		let (mut server, dir) = start_with(NO_GRACE, idle, Some(parent.id())).await;
		let mut ws = client(&server).await;
		let (id, _slot) = spawn_shell(&mut ws, dir.path()).await;
		ws.close(None).await.unwrap();
		drop(ws);
		// Past the parent poll and the idle exit.
		tokio::time::sleep(Duration::from_millis(1500)).await;
		assert!(server.exited.try_recv().is_err(), "the core left with a live terminal");
		let mut ws = client(&server).await;
		let list = request(&mut ws, 2, "terminal.list", Value::Null).await;
		assert!(list.as_array().unwrap().iter().any(|t| t["id"] == id.as_str()), "{list}");
		shutdown(&mut ws, server).await;
	});
}

/// On Windows "Stop all" is the only kill: the core outlives its clients.
#[cfg(windows)]
#[test]
fn core_shutdown_kills_live_terminals() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut ws = client(&server).await;
		let (_id, slot) = spawn_shell(&mut ws, dir.path()).await;
		type_line(&mut ws, slot, PRINT_PID).await;
		let out = read_until(&mut ws, slot, Duration::from_secs(10), |s| pid_in(s).is_some()).await;
		let pid = pid_in(&out).unwrap();
		shutdown(&mut ws, server).await;
		assert!(!qursor_core::services::ide::lockfile::pid_is_alive(pid), "shell {pid} survived");
	});
}

/// A restart to update: the Claude sessions answer from `suspended.json` after.
#[test]
fn core_suspend_all_saves_the_claude_sessions_then_stops() {
	use qursor_core::models::SettingKey;
	use qursor_core::services::{profiles, settings};
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		// A `claude` that waits: the binary is not under test.
		#[cfg(windows)]
		let claude = {
			let path = dir.path().join("claude.cmd");
			std::fs::write(&path, "@ping -n 30 127.0.0.1 >nul\r\n").unwrap();
			path
		};
		#[cfg(not(windows))]
		let claude = {
			use std::os::unix::fs::PermissionsExt;
			let path = dir.path().join("claude");
			std::fs::write(&path, "#!/bin/sh\nsleep 30\n").unwrap();
			std::fs::set_permissions(&path, std::fs::Permissions::from_mode(0o755)).unwrap();
			path
		};
		let db = qursor_core::db::Db::open(dir.path()).unwrap();
		let claude = claude.to_string_lossy().into_owned();
		db.with(|c| settings::set(c, SettingKey::ClaudeBinaryPath, Some(&claude))).unwrap();
		// As the app does before the first scan: the sessions' store, and their
		// IDE lockfiles, in the temp dir.
		profiles::ensure_default(&db, &dir.path().join("claude")).unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let server = server::start(config).await.expect("server starts");
		let mut ws = client(&server).await;
		let sessions =
			["11111111-2222-3333-4444-555555555555", "22222222-2222-3333-4444-555555555555"];
		for (n, session) in sessions.iter().enumerate() {
			let opts =
				json!({"sessionId":session,"projectId":"p1","cwd":dir.path(),"cols":80,"rows":24});
			request(&mut ws, n as u64 + 1, "terminal.spawn", opts).await;
		}
		let counts = request(&mut ws, 10, "core.suspendAll", json!({})).await;
		assert_eq!(counts, json!({"suspended":2,"notSuspended":0}));
		tokio::time::timeout(Duration::from_secs(5), server.exited).await.unwrap().unwrap();
		let saved = std::fs::read(dir.path().join("core").join("suspended.json")).unwrap();
		let saved: Vec<Value> = serde_json::from_slice(&saved).unwrap();
		let mut ids: Vec<_> = saved.iter().map(|s| s["sessionId"].as_str().unwrap()).collect();
		ids.sort();
		assert_eq!(ids, sessions);
	});
}

/// A host's agent session (ADR-0136): its project is added on the host, and
/// the tab's key comes back from `terminal.list` to find it after a restart.
#[cfg(unix)]
#[test]
fn a_host_project_runs_an_agent_found_again_by_its_key() {
	use qursor_core::models::SettingKey;
	use qursor_core::services::{profiles, settings};
	use std::os::unix::fs::PermissionsExt;
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		let claude = dir.path().join("claude");
		std::fs::write(&claude, "#!/bin/sh\nsleep 30\n").unwrap();
		std::fs::set_permissions(&claude, std::fs::Permissions::from_mode(0o755)).unwrap();
		let db = qursor_core::db::Db::open(dir.path()).unwrap();
		let claude = claude.to_string_lossy().into_owned();
		db.with(|c| settings::set(c, SettingKey::ClaudeBinaryPath, Some(&claude))).unwrap();
		profiles::ensure_default(&db, &dir.path().join("claude-store")).unwrap();
		let project_dir = dir.path().join("repo");
		std::fs::create_dir(&project_dir).unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let server = server::start(config).await.expect("server starts");
		let mut ws = client(&server).await;

		for (n, bad) in ["repo", claude.as_str()].into_iter().enumerate() {
			let v = reply(&mut ws, 1 + n as u64, "project.add", json!({"path": bad})).await;
			assert_eq!(v["type"], "rpc_error", "{bad}: {v}");
		}
		let project = request(&mut ws, 3, "project.add", json!({"path": project_dir})).await;
		let again = request(&mut ws, 4, "project.add", json!({"path": project_dir})).await;
		assert_eq!(project["id"], again["id"]);
		let listed = request(&mut ws, 8, "project.list", json!({})).await;
		assert_eq!(listed.as_array().map(|l| l.len()), Some(1), "{listed}");
		assert_eq!(listed[0]["id"], project["id"]);

		let project_id = project["id"].as_str().unwrap();
		let session = request(
			&mut ws,
			5,
			"session.start",
			json!({"projectId": project_id, "agent": "claude"}),
		)
		.await;
		let opts = json!({"sessionId": session, "projectId": project_id, "cwd": project_dir,
			"cols": 80, "rows": 24, "agent": "claude", "clientKey": "host-tab:1"});
		let spawned = request(&mut ws, 6, "terminal.spawn", opts).await;
		let list = request(&mut ws, 7, "terminal.list", json!({})).await;
		let found = list
			.as_array()
			.unwrap()
			.iter()
			.find(|t| t["clientKey"] == "host-tab:1")
			.unwrap_or_else(|| panic!("no terminal with the key: {list}"));
		assert_eq!(found["id"], spawned["id"]);
		assert_eq!(found["projectId"], project_id);
		assert_eq!(found["sessionId"], session);
		assert_eq!(found["kind"], "agent");
		shutdown(&mut ws, server).await;
	});
}

/// "Continue with…" (F53): a Claude transcript becomes a Codex session's first
/// message under a fresh id, and the new id remembers where it came from.
#[test]
fn a_session_is_handed_over_to_another_agent() {
	use qursor_core::services::profiles;
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		let db = qursor_core::db::Db::open(dir.path()).unwrap();
		let store = dir.path().join("claude-store");
		profiles::ensure_default(&db, &store).unwrap();
		let project_dir = dir.path().join("repo");
		std::fs::create_dir(&project_dir).unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let server = server::start(config).await.expect("server starts");
		let mut ws = client(&server).await;
		let project = request(&mut ws, 1, "project.add", json!({"path": project_dir})).await;
		let project_id = project["id"].as_str().unwrap();
		let folder =
			db.with(|c| qursor_core::services::workspace::project_path(c, project_id)).unwrap();
		let source = "33333333-2222-3333-4444-555555555555";
		let transcript = qursor_core::agents::claude::transcript_path(&store, &folder, source);
		std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
		let fixture = concat!(
			env!("CARGO_MANIFEST_DIR"),
			"/../../tests/fixtures/intelligence/claude-session-a.jsonl"
		);
		std::fs::copy(fixture, &transcript).unwrap();

		let params = json!({"projectId": project_id, "sessionId": source, "agent": "codex"});
		let h = request(&mut ws, 2, "session.handoff", params).await;
		let prompt = h["prompt"].as_str().unwrap();
		assert!(prompt.contains("Implement the importer for CSV files"), "{prompt}");
		assert!(prompt.ends_with("Continued from Claude Code: Implement the importer for CSV files. Always keep the functions small."));
		assert_eq!(h["agent"], "codex");
		assert_eq!(h["omitted"], 0);
		assert_eq!(h["worktree"], Value::Null);
		assert_eq!(h["cwd"], json!(folder));
		let id = h["sessionId"].as_str().unwrap();
		assert_ne!(id, source);

		let origin = request(&mut ws, 3, "session.handoffOrigin", json!({"sessionId": id})).await;
		assert_eq!(origin["fromSessionId"], source);
		assert_eq!(origin["fromAgent"], "claude");
		assert!(origin["createdAt"].as_i64().is_some(), "{origin}");
		let none = request(&mut ws, 4, "session.handoffOrigin", json!({"sessionId": source})).await;
		assert_eq!(none, Value::Null);

		let same = json!({"projectId": project_id, "sessionId": source, "agent": "claude"});
		let v = reply(&mut ws, 5, "session.handoff", same).await;
		assert_eq!(v["error"]["kind"], "InvalidInput", "{v}");
		assert!(v.to_string().contains("already runs in Claude Code"), "{v}");
		let missing = json!({"projectId": project_id, "sessionId": "nope", "agent": "codex"});
		let v = reply(&mut ws, 6, "session.handoff", missing).await;
		assert_eq!(v["error"]["kind"], "InvalidInput", "{v}");
		assert!(v.to_string().contains("no transcript to hand over"), "{v}");
		shutdown(&mut ws, server).await;
	});
}

/// A handoff back (F53, ADR-0152): Claude A to Codex B, then B back to Claude
/// resumes A with what B did, and a second return sends only what came after.
#[test]
fn a_handoff_back_resumes_the_earlier_session_with_the_delta() {
	use qursor_core::services::profiles;
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		let db = qursor_core::db::Db::open(dir.path()).unwrap();
		let store = dir.path().join("claude-store");
		let codex_store = dir.path().join("codex-store");
		profiles::ensure_default(&db, &store).unwrap();
		profiles::ensure_default_for(&db, "codex", &codex_store).unwrap();
		let project_dir = dir.path().join("repo");
		std::fs::create_dir(&project_dir).unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let server = server::start(config).await.expect("server starts");
		let mut ws = client(&server).await;
		let project = request(&mut ws, 1, "project.add", json!({"path": project_dir})).await;
		let project_id = project["id"].as_str().unwrap();
		let folder =
			db.with(|c| qursor_core::services::workspace::project_path(c, project_id)).unwrap();
		let a = "33333333-2222-3333-4444-555555555555";
		let transcript = qursor_core::agents::claude::transcript_path(&store, &folder, a);
		std::fs::create_dir_all(transcript.parent().unwrap()).unwrap();
		std::fs::copy(
			concat!(env!("CARGO_MANIFEST_DIR"), "/../../tests/fixtures/intelligence/claude-session-a.jsonl"),
			&transcript,
		)
		.unwrap();

		let to_codex = json!({"projectId": project_id, "sessionId": a, "agent": "codex"});
		let h = request(&mut ws, 2, "session.handoff", to_codex).await;
		assert_eq!((h["resumed"].clone(), h["delivered"].clone()), (json!(false), json!(false)));
		let b = h["sessionId"].as_str().unwrap().to_string();
		// B's rollout: the handoff it was started with, then its own work.
		let rollout = codex_store
			.join("sessions/2026/12/09")
			.join(format!("rollout-2026-12-09T10-00-00-{b}.jsonl"));
		std::fs::create_dir_all(rollout.parent().unwrap()).unwrap();
		let user = |text: &str| {
			json!({"type":"response_item","payload":{"type":"message","role":"user","content":[{"type":"input_text","text":text}]}}).to_string() + "\n"
		};
		let meta = json!({"type":"session_meta","payload":{"id":b,"cwd":folder}}).to_string();
		let first = format!("{meta}\n{}{}", user(h["prompt"].as_str().unwrap()), user("WORK IN CODEX"));
		std::fs::write(&rollout, &first).unwrap();

		let back = json!({"projectId": project_id, "sessionId": b, "agent": "claude"});
		let r = request(&mut ws, 3, "session.handoff", back.clone()).await;
		assert_eq!(r["sessionId"], a, "{r}");
		assert_eq!((r["resumed"].clone(), r["delivered"].clone()), (json!(true), json!(false)));
		assert_eq!(r["agent"], "claude");
		let prompt = r["prompt"].as_str().unwrap();
		assert!(prompt.contains("since you last saw it") && prompt.contains("WORK IN CODEX"), "{prompt}");
		assert!(!prompt.contains("Implement the importer"), "A's own handoff is dropped: {prompt}");
		// Not live: A has seen nothing until the renderer resumes it with the prompt.
		use qursor_core::services::sessions::seen_to;
		assert_eq!(seen_to(&db, a, &b).unwrap(), None);
		let resume = json!({"sessionId": a, "projectId": project_id, "cwd": project_dir,
			"cols": 80, "rows": 24, "agent": "claude", "initialPrompt": prompt});
		let spawned = request(&mut ws, 30, "terminal.spawn", resume).await;
		assert!(seen_to(&db, a, &b).unwrap().is_some());
		request(&mut ws, 31, "terminal.kill", json!({"id": spawned["id"]})).await;
		for n in 32.. {
			let list = request(&mut ws, n, "terminal.list", json!({})).await;
			if !list.as_array().unwrap().iter().any(|t| t["id"] == spawned["id"]) {
				break;
			}
			assert!(n < 300, "the resumed session never exited: {list}");
			tokio::time::sleep(Duration::from_millis(20)).await;
		}

		std::fs::write(&rollout, format!("{first}{}", user("LATER IN CODEX"))).unwrap();
		let r = request(&mut ws, 4, "session.handoff", back).await;
		assert_eq!(r["sessionId"], a);
		let prompt = r["prompt"].as_str().unwrap();
		assert!(prompt.contains("LATER IN CODEX"), "{prompt}");
		assert!(!prompt.contains("WORK IN CODEX"), "only after the mark: {prompt}");
		shutdown(&mut ws, server).await;
	});
}

/// With nothing to kill the core stops at once: the reply must still come first.
#[test]
fn the_reply_to_a_stopping_request_always_arrives() {
	runtime().block_on(async {
		for n in 0..20 {
			let (server, _dir) = start(NO_GRACE).await;
			let mut ws = client(&server).await;
			let counts = request(&mut ws, n, "core.suspendAll", json!({})).await;
			assert_eq!(counts, json!({"suspended":0,"notSuspended":0}));
			tokio::time::timeout(Duration::from_secs(5), server.exited).await.unwrap().unwrap();
		}
	});
}

#[cfg(windows)]
#[test]
fn an_empty_core_exits_after_idle() {
	runtime().block_on(async {
		let (server, _dir) = start_with(NO_GRACE, Duration::from_millis(200), None).await;
		let mut ws = client(&server).await;
		ws.close(None).await.unwrap();
		drop(ws);
		tokio::time::timeout(Duration::from_secs(3), server.exited)
			.await
			.expect("an empty core left after the idle exit")
			.unwrap();
	});
}

/// No client is left to see the exit: the exit itself arms the idle check.
#[cfg(windows)]
#[test]
fn the_last_terminal_ending_unattended_lets_the_core_exit() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start_with(NO_GRACE, Duration::from_millis(200), None).await;
		let mut ws = client(&server).await;
		let (_id, slot) = spawn_shell(&mut ws, dir.path()).await;
		type_line(&mut ws, slot, "Start-Sleep 2; exit").await;
		ws.close(None).await.unwrap();
		drop(ws);
		tokio::time::timeout(Duration::from_secs(15), server.exited)
			.await
			.expect("the core left once its last terminal ended")
			.unwrap();
	});
}

#[test]
fn slow_client_closed_over_8mib() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(NO_GRACE).await;
		let mut watcher = client(&server).await;
		let mut slow = client(&server).await;
		let (id, slot) = spawn_shell(&mut slow, dir.path()).await;
		#[cfg(windows)]
		let flood = "while($true){'y' * 512}";
		#[cfg(not(windows))]
		let flood = "yes";
		type_line(&mut slow, slot, flood).await;
		// From here `slow` is never read. Inside the 20 s silence rule, so the
		// queue is what closes it.
		let deadline = Instant::now() + Duration::from_secs(15);
		while server.client_count() > 1 {
			assert!(Instant::now() < deadline, "the slow client was never dropped");
			tokio::time::sleep(Duration::from_millis(100)).await;
		}
		let list = request(&mut watcher, 3, "terminal.list", Value::Null).await;
		assert!(list.as_array().unwrap().iter().any(|t| t["id"] == id.as_str()), "{list}");
		drop(slow);
		shutdown(&mut watcher, server).await;
	});
}

#[test]
fn vault_and_servers_answer_over_rpc() {
	runtime().block_on(async {
		let (server, _dir) = start(NO_GRACE).await;
		let mut ws = client(&server).await;
		let status = request(&mut ws, 1, "vault.status", Value::Null).await;
		assert!(status["locked"].is_boolean(), "{status}");
		let opts = json!({"serverId":"nope","clientKey":"k","cols":80,"rows":24});
		let err = reply(&mut ws, 2, "server.openShell", opts).await;
		assert_eq!(err["type"], "rpc_error");
		assert_eq!(err["error"]["kind"], "NotFound", "{err}");
		let err = reply(&mut ws, 3, "no.such", Value::Null).await;
		assert_eq!(err["type"], "rpc_error");
		let book = request(&mut ws, 4, "server.list", Value::Null).await;
		assert!(book["servers"].as_array().is_some_and(|s| s.is_empty()), "{book}");
		let tunnels = request(&mut ws, 5, "tunnel.list", json!({"serverId":"nope"})).await;
		assert_eq!(tunnels, json!([]));
		let err = reply(&mut ws, 6, "sftp.list", json!({"serverId":"nope","path":""})).await;
		assert_eq!(err["error"]["kind"], "NotFound", "{err}");
		let counts = request(&mut ws, 7, "core.counts", Value::Null).await;
		assert_eq!(counts, json!({"live":0,"working":0,"agents":0,"sessionIds":[]}));
		let go = request(&mut ws, 8, "usage.go", Value::Null).await;
		assert_eq!(go, json!({"source":null,"status":"noKey","usage":null}));
		shutdown(&mut ws, server).await;
	});
}

/// No OS keychain: the test must never touch the human's own vault key.
struct NoKeychain;
impl qursor_core::services::vault::KeyStore for NoKeychain {
	fn load(&self) -> Result<Option<Vec<u8>>, String> {
		Ok(None)
	}
	fn save(&self, _: &[u8]) -> Result<(), String> {
		Ok(())
	}
	fn delete(&self) -> Result<(), String> {
		Ok(())
	}
}

#[test]
fn vault_relocks_when_the_last_app_leaves() {
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		qursor_core::db::Db::open(dir.path()).unwrap();
		let path = dir.path().join("secrets.vault");
		let vault = qursor_core::services::vault::Vault::open(path, Box::new(NoKeychain)).unwrap();
		vault.set_master_password(Some("correct horse")).unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let server = server::start(config).await.expect("server starts");

		let mut app = client_as(&server, "renderer").await;
		let status =
			request(&mut app, 1, "vault.unlock", json!({"password":"correct horse"})).await;
		assert_eq!(status["locked"], false, "{status}");
		// A CLI is not an app: with only it left the vault locks.
		let mut cli = client(&server).await;
		app.close(None).await.unwrap();
		drop(app);
		let deadline = Instant::now() + Duration::from_secs(5);
		loop {
			let status = request(&mut cli, 2, "vault.status", Value::Null).await;
			if status["locked"] == true {
				break;
			}
			assert!(Instant::now() < deadline, "the vault stayed unlocked: {status}");
			tokio::time::sleep(Duration::from_millis(50)).await;
		}
		shutdown(&mut cli, server).await;
	});
}

#[test]
fn vault_stays_unlocked_while_an_app_remains() {
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		qursor_core::db::Db::open(dir.path()).unwrap();
		let path = dir.path().join("secrets.vault");
		let vault = qursor_core::services::vault::Vault::open(path, Box::new(NoKeychain)).unwrap();
		vault.set_master_password(Some("correct horse")).unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let server = server::start(config).await.expect("server starts");

		let mut first = client_as(&server, "renderer").await;
		let mut second = client_as(&server, "app").await;
		let status =
			request(&mut first, 1, "vault.unlock", json!({"password":"correct horse"})).await;
		assert_eq!(status["locked"], false, "{status}");
		first.close(None).await.unwrap();
		drop(first);
		let deadline = Instant::now() + Duration::from_secs(5);
		while server.client_count() > 1 {
			assert!(Instant::now() < deadline, "the first app never left");
			tokio::time::sleep(Duration::from_millis(20)).await;
		}
		// `left` locks after the count drops: give a wrongful relock time to land.
		tokio::time::sleep(Duration::from_millis(300)).await;
		let status = request(&mut second, 2, "vault.status", Value::Null).await;
		assert_eq!(status["locked"], false, "{status}");
		shutdown(&mut second, server).await;
	});
}

#[cfg(not(windows))]
#[test]
fn no_join_once_the_grace_has_run_out() {
	let _spawn = spawn_lock();
	runtime().block_on(async {
		let (server, dir) = start(Duration::from_millis(200)).await;
		// A terminal, so `kill_all` spends its own 500 ms: with none it returns
		// at once and the core stops accepting.
		let mut first = client(&server).await;
		spawn_shell(&mut first, dir.path()).await;
		first.close(None).await.unwrap();
		drop(first);
		// Past the grace, inside `kill_all`'s 500 ms: still accepting, no
		// longer letting anyone in.
		tokio::time::sleep(Duration::from_millis(350)).await;
		let mut ws = connect(server.port).await;
		ws.send(hello(&server.secret)).await.unwrap();
		assert_closed_without_info(&mut ws).await;
		tokio::time::timeout(Duration::from_secs(3), server.exited).await.unwrap().unwrap();
	});
}

#[test]
fn refuses_a_data_folder_the_app_never_migrated() {
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: NO_GRACE,
			idle_exit: NO_GRACE,
			parent_pid: None,
			service: None,
		};
		let Err(error) = server::start(config).await else { panic!("the core started") };
		assert!(error.downcast_ref::<qursor_core::db::NotReady>().is_some(), "{error:#}");
	});
}

/// A server's core (ADR-0131): no app migrates for it, and no client is not a
/// reason to leave.
#[test]
fn a_service_migrates_itself_and_outlives_its_clients() {
	runtime().block_on(async {
		let dir = tempfile::TempDir::new().unwrap();
		let config = Config {
			data_dir: dir.path().to_path_buf(),
			grace: Duration::from_millis(50),
			idle_exit: Duration::from_millis(50),
			parent_pid: None,
			service: Some(qursor_core::server::Service::default()),
		};
		let mut server = server::start(config).await.expect("a service starts on an empty folder");
		assert!(dir.path().join("factorai.db").is_file());
		let mut ws = connect(server.port).await;
		ws.send(hello(&server.secret)).await.unwrap();
		let info = next_json(&mut ws).await;
		assert_eq!(info["features"], json!(["service"]), "{info}");
		ws.close(None).await.unwrap();
		drop(ws);
		tokio::time::sleep(Duration::from_millis(500)).await;
		assert!(server.exited.try_recv().is_err(), "the service left with no client");
		client(&server).await;
	});
}

#[test]
fn a_hello_in_another_protocol_is_closed_with_the_reason() {
	runtime().block_on(async {
		let (server, _dir) = start(NO_GRACE).await;
		let mut ws = connect(server.port).await;
		let hello = json!({"type":"hello","secret":server.secret,"clientId":"t","clientType":"cli",
			"protocolVersion":2,"appVersion":"test","capabilities":[]});
		ws.send(Message::Text(hello.to_string().into())).await.unwrap();
		match tokio::time::timeout(Duration::from_secs(5), ws.next()).await {
			Ok(Some(Ok(Message::Close(Some(f))))) => {
				assert!(f.reason.contains("protocol 1, not 2"), "{}", f.reason)
			}
			other => panic!("expected a close with a reason: {other:?}"),
		}
	});
}
