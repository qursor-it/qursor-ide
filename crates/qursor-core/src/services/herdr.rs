//! herdr-core runs the terminals on a server (ADR-0131, B1).
//!
//! A herdr terminal is presented as a `portable_pty` master and child, as an
//! SSH shell is in `ssh::pty`: `TerminalManager::attach` streams, resizes,
//! writes to and kills it like any other PTY. The program lives in a herdr
//! holder process, so it outlives this core.
//!
//! Wire (herdr-core generation 1): one JSON line `hello {framed:true}` and its
//! reply, then frames `[channel u32 LE][kind u8][len u32 LE][payload]` both
//! ways. Channel 0 is JSON-RPC; `terminal.attach` returns a channel carrying
//! the first paint, then live bytes. The pipe is `herdr-core connect`'s stdio.
//!
//! Blocking threads, not tasks: every caller here is a PTY thread or a
//! `spawn_blocking` body, as with the native PTY.

use std::collections::HashMap;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::{ChildStdin, ChildStdout, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{anyhow, bail, Context};
use parking_lot::Mutex;
use portable_pty::{Child, ChildKiller, CommandBuilder, ExitStatus, MasterPty, PtySize};
use serde_json::{json, Value};
use tracing::warn;

/// The only protocol generation this client speaks ("the API only grows").
const GENERATION: u64 = 1;
const DATA: u8 = 0;
const CREDIT: u8 = 1;
const CLOSE: u8 = 2;
const RESIZE: u8 = 3;
const CALL_TIMEOUT: Duration = Duration::from_secs(15);
/// The exit code reported when the stream ended without one: the connection
/// to herdr was lost, which does not mean the program ended.
const NO_STATUS: u32 = 255;
/// The label that maps a herdr terminal back to its Qursor session (ADR-0131 §5).
pub const SESSION_LABEL: &str = "qursor.session";
/// Every terminal the core starts carries its project, a shell included.
pub const PROJECT_LABEL: &str = "qursor.project";
/// `agent` or `shell`, and for an agent which one; for a shell, the
/// renderer's pane key. Enough to register the terminal again after a restart.
pub const KIND_LABEL: &str = "qursor.kind";
pub const AGENT_LABEL: &str = "qursor.agent";
pub const KEY_LABEL: &str = "qursor.key";
/// `<port>:<token>` of an agent's tool server, so a restarted core serves it
/// where the agent's `--mcp-config` already points. No new exposure: the
/// token is in the agent's argv or environment, readable by this user.
pub const TOOLS_LABEL: &str = "qursor.tools";
/// The terminal's id in Qursor, kept by a restarted core so a client that
/// re-attaches by id finds it again (F51).
pub const ID_LABEL: &str = "qursor.id";
/// Scrollback painted first when a restarted core attaches again.
pub const ADOPT_HISTORY: u32 = 2000;

pub fn encode(channel: u32, kind: u8, payload: &[u8]) -> Vec<u8> {
	let mut f = Vec::with_capacity(9 + payload.len());
	f.extend_from_slice(&channel.to_le_bytes());
	f.push(kind);
	f.extend_from_slice(&(payload.len() as u32).to_le_bytes());
	f.extend_from_slice(payload);
	f
}

/// One frame from `r`, or `None` at end of stream.
fn read_frame(r: &mut impl Read) -> std::io::Result<Option<(u32, u8, Vec<u8>)>> {
	let mut h = [0u8; 9];
	match r.read_exact(&mut h) {
		Ok(()) => {}
		Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => return Ok(None),
		Err(e) => return Err(e),
	}
	let channel = u32::from_le_bytes([h[0], h[1], h[2], h[3]]);
	let len = u32::from_le_bytes([h[5], h[6], h[7], h[8]]) as usize;
	let mut payload = vec![0; len];
	r.read_exact(&mut payload)?;
	Ok(Some((channel, h[4], payload)))
}

/// Where one attach channel's frames go.
struct Route {
	out: Option<Sender<Vec<u8>>>,
	exit: Option<Sender<u32>>,
}

impl Route {
	fn close(&mut self, code: u32) {
		self.out = None;
		if let Some(exit) = self.exit.take() {
			let _ = exit.send(code);
		}
	}
}

#[derive(Default)]
struct Routes {
	live: HashMap<u32, Route>,
	/// Frames that came before their channel was registered.
	early: HashMap<u32, Vec<(u8, Vec<u8>)>>,
	lost: bool,
}

struct Inner {
	stdin: Mutex<ChildStdin>,
	proc: Mutex<std::process::Child>,
	next_id: AtomicU64,
	replies: Mutex<HashMap<u64, Sender<Value>>>,
	routes: Mutex<Routes>,
}

impl Inner {
	fn send(&self, channel: u32, kind: u8, payload: &[u8]) -> std::io::Result<()> {
		let mut w = self.stdin.lock();
		w.write_all(&encode(channel, kind, payload))?;
		w.flush()
	}

	fn deliver(&self, channel: u32, kind: u8, payload: Vec<u8>) {
		let mut routes = self.routes.lock();
		let Some(route) = routes.live.get_mut(&channel) else {
			routes.early.entry(channel).or_default().push((kind, payload));
			return;
		};
		match kind {
			DATA => {
				let n = payload.len() as u32;
				if route.out.as_ref().is_some_and(|out| out.send(payload).is_ok()) {
					// shortcut: credit on receipt, not on consumption; the PTY
					// reader drains promptly. Credit on read if memory grows.
					let _ = self.send(channel, CREDIT, &n.to_le_bytes());
				}
			}
			CLOSE => {
				route.close(exit_code(&payload));
				routes.live.remove(&channel);
			}
			_ => {}
		}
	}

	fn read_loop(self: Arc<Self>, mut out: BufReader<ChildStdout>) {
		loop {
			match read_frame(&mut out) {
				Ok(Some((0, _, payload))) => {
					let Ok(msg) = serde_json::from_slice::<Value>(&payload) else { continue };
					let id = msg.get("id").and_then(Value::as_u64);
					if let Some(tx) = id.and_then(|id| self.replies.lock().remove(&id)) {
						let _ = tx.send(msg);
					}
				}
				Ok(Some((channel, kind, payload))) => self.deliver(channel, kind, payload),
				Ok(None) | Err(_) => break,
			}
		}
		warn!("the connection to herdr-core ended");
		let mut routes = self.routes.lock();
		routes.lost = true;
		for (_, mut route) in routes.live.drain() {
			route.close(NO_STATUS);
		}
		self.replies.lock().clear();
	}
}

/// A close frame's payload, `{exit_code, signal, reason}`, as an exit code.
fn exit_code(payload: &[u8]) -> u32 {
	let v: Value = serde_json::from_slice(payload).unwrap_or(Value::Null);
	if let Some(code) = v["exit_code"].as_i64() {
		return code as u32;
	}
	match v["signal"].as_u64() {
		Some(signal) => 128 + signal as u32,
		None => NO_STATUS,
	}
}

/// One connection to herdr-core. Cheap to clone; ends `herdr-core connect`
/// when the last clone goes (the terminals stay: that is herdr's point).
#[derive(Clone)]
pub struct Herdr(Arc<Inner>);

impl Drop for Inner {
	fn drop(&mut self) {
		let mut p = self.proc.lock();
		let _ = p.kill();
		let _ = p.wait();
	}
}

impl Herdr {
	/// Start `connect` (a command for `herdr-core connect`, maybe with its
	/// environment) and say hello. Refuses another protocol generation.
	pub fn connect(mut connect: Command) -> anyhow::Result<Self> {
		let mut proc = connect
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(Stdio::null())
			.spawn()
			.context("could not start herdr-core connect")?;
		let mut stdin = proc.stdin.take().context("no stdin")?;
		let mut stdout = BufReader::new(proc.stdout.take().context("no stdout")?);
		stdin.write_all(
			b"{\"jsonrpc\":\"2.0\",\"id\":0,\"method\":\"hello\",\"params\":{\"framed\":true}}\n",
		)?;
		stdin.flush()?;
		let mut line = String::new();
		stdout.read_line(&mut line)?;
		let reply: Value = serde_json::from_str(&line).context("herdr-core said no hello")?;
		if let Some(error) = reply.get("error") {
			bail!("herdr-core refused hello: {error}");
		}
		let generation = reply["result"]["generation"].as_u64();
		if generation != Some(GENERATION) {
			bail!("herdr-core speaks generation {generation:?}, this core {GENERATION}");
		}
		let inner = Arc::new(Inner {
			stdin: Mutex::new(stdin),
			proc: Mutex::new(proc),
			next_id: AtomicU64::new(1),
			replies: Mutex::default(),
			routes: Mutex::default(),
		});
		let reader = inner.clone();
		std::thread::Builder::new()
			.name("herdr-reader".into())
			.spawn(move || reader.read_loop(stdout))?;
		Ok(Self(inner))
	}

	pub fn call(&self, method: &str, params: Value) -> anyhow::Result<Value> {
		let id = self.0.next_id.fetch_add(1, Ordering::Relaxed);
		let (tx, rx) = mpsc::channel();
		self.0.replies.lock().insert(id, tx);
		let msg = json!({"jsonrpc":"2.0","id":id,"method":method,"params":params});
		if let Err(e) = self.0.send(0, DATA, msg.to_string().as_bytes()) {
			self.0.replies.lock().remove(&id);
			return Err(e).context("herdr-core is gone");
		}
		let reply = rx.recv_timeout(CALL_TIMEOUT).map_err(|_| {
			self.0.replies.lock().remove(&id);
			anyhow!("{method}: no reply from herdr-core")
		})?;
		if let Some(error) = reply.get("error") {
			bail!("{method}: {error}");
		}
		Ok(reply["result"].clone())
	}

	/// Run `cmd` in a new herdr terminal and attach to it.
	///
	/// The environment travels in the request, never in argv where `ps` would
	/// show a token. herdr only adds to its own environment, so a variable the
	/// spawn removed (an inherited `CLAUDE_CODE_SSE_PORT`) is unset by
	/// `env -u` in front of the program: names only.
	pub fn spawn(
		&self,
		cmd: &CommandBuilder,
		size: PtySize,
		labels: &[(&str, &str)],
	) -> anyhow::Result<(Box<dyn MasterPty + Send>, Box<dyn Child + Send + Sync>)> {
		let env: serde_json::Map<String, Value> =
			cmd.iter_full_env_as_str().map(|(k, v)| (k.to_string(), v.into())).collect();
		let mut argv: Vec<String> = vec!["env".into()];
		for (name, _) in std::env::vars_os() {
			if let Some(name) = name.to_str().filter(|n| !env.contains_key(*n)) {
				argv.extend(["-u".into(), name.to_string()]);
			}
		}
		if cmd.is_default_prog() {
			let shell = env.get("SHELL").and_then(Value::as_str).unwrap_or("/bin/sh");
			argv.extend([shell.to_string(), "-l".into()]);
		} else {
			for a in cmd.get_argv() {
				argv.push(a.to_str().context("an argument is not UTF-8")?.to_string());
			}
		}
		let labels: serde_json::Map<String, Value> =
			labels.iter().map(|(k, v)| (k.to_string(), Value::from(*v))).collect();
		let mut params = json!({
			"argv": argv,
			"env": env,
			"labels": labels,
			"size": {"cols": size.cols, "rows": size.rows},
			"no_parent": true,
			"no_notify": true,
		});
		if let Some(cwd) = cmd.get_cwd().and_then(|c| c.to_str()) {
			params["cwd"] = cwd.into();
		}
		let run = self.call("terminal.run", params)?;
		let address = run["address"].as_str().context("terminal.run without an address")?;
		let pid = run["pid"].as_u64().and_then(|p| u32::try_from(p).ok());
		self.open(address, pid, size, 0)
	}

	/// Attach to a live terminal: its first paint (with `history` lines of
	/// scrollback), then its live bytes.
	pub fn open(
		&self,
		address: &str,
		pid: Option<u32>,
		size: PtySize,
		history: u32,
	) -> anyhow::Result<(Box<dyn MasterPty + Send>, Box<dyn Child + Send + Sync>)> {
		let (out_tx, out_rx) = mpsc::channel();
		let (exit_tx, exit_rx) = mpsc::channel();
		let r = self.call(
			"terminal.attach",
			json!({"terminal": address, "cols": size.cols, "rows": size.rows, "history": history}),
		)?;
		let channel = r["channel"].as_u64().and_then(|c| u32::try_from(c).ok());
		let channel = channel.context("terminal.attach without a channel")?;
		{
			let mut routes = self.0.routes.lock();
			if routes.lost {
				bail!("the connection to herdr-core is gone");
			}
			routes.live.insert(channel, Route { out: Some(out_tx), exit: Some(exit_tx) });
			let early = routes.early.remove(&channel).unwrap_or_default();
			drop(routes);
			for (kind, payload) in early {
				self.0.deliver(channel, kind, payload);
			}
		}
		let killer = Killer { herdr: self.clone(), address: address.to_string(), pid };
		let master = HerdrMaster {
			herdr: self.clone(),
			channel,
			size: Mutex::new(size),
			reader: Mutex::new(Some(ChanReader { rx: out_rx, buf: Vec::new(), pos: 0 })),
		};
		let child = HerdrChild { killer, pid, exit: Mutex::new(exit_rx), done: None };
		Ok((Box::new(master), Box::new(child)))
	}
}

struct HerdrMaster {
	herdr: Herdr,
	channel: u32,
	size: Mutex<PtySize>,
	/// Handed out once, as in `ssh::pty`: a second reader would steal bytes.
	reader: Mutex<Option<ChanReader>>,
}

impl MasterPty for HerdrMaster {
	fn resize(&self, size: PtySize) -> anyhow::Result<()> {
		*self.size.lock() = size;
		let mut p = size.cols.to_le_bytes().to_vec();
		p.extend_from_slice(&size.rows.to_le_bytes());
		Ok(self.herdr.0.send(self.channel, RESIZE, &p)?)
	}

	fn get_size(&self) -> anyhow::Result<PtySize> {
		Ok(*self.size.lock())
	}

	fn try_clone_reader(&self) -> anyhow::Result<Box<dyn Read + Send>> {
		let r = self.reader.lock().take().ok_or_else(|| anyhow!("reader already taken"))?;
		Ok(Box::new(r))
	}

	fn take_writer(&self) -> anyhow::Result<Box<dyn Write + Send>> {
		Ok(Box::new(ChanWriter { herdr: self.herdr.clone(), channel: self.channel }))
	}

	#[cfg(unix)]
	fn process_group_leader(&self) -> Option<libc::pid_t> {
		None
	}

	#[cfg(unix)]
	fn as_raw_fd(&self) -> Option<std::os::unix::io::RawFd> {
		None
	}
}

struct ChanReader {
	rx: Receiver<Vec<u8>>,
	buf: Vec<u8>,
	pos: usize,
}

impl Read for ChanReader {
	fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
		if self.pos >= self.buf.len() {
			match self.rx.recv() {
				Ok(b) => (self.buf, self.pos) = (b, 0),
				// The stream closed: end of file, as a closed PTY reads.
				Err(_) => return Ok(0),
			}
		}
		let n = out.len().min(self.buf.len() - self.pos);
		out[..n].copy_from_slice(&self.buf[self.pos..self.pos + n]);
		self.pos += n;
		Ok(n)
	}
}

struct ChanWriter {
	herdr: Herdr,
	channel: u32,
}

impl Write for ChanWriter {
	fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
		self.herdr.0.send(self.channel, DATA, data)?;
		Ok(data.len())
	}

	fn flush(&mut self) -> std::io::Result<()> {
		Ok(())
	}
}

/// Ends the program and its whole session. herdr signals the shell's process
/// group and the foreground one, HUP then TERM then KILL, but stops as soon as
/// the shell has exited: a job that ignores HUP (started under `nohup`, or
/// from a core that was) outlives it, reparented to PID 1 (#27).
#[derive(Clone)]
struct Killer {
	herdr: Herdr,
	address: String,
	/// The shell's pid, which is also its session id: herdr `setsid`s it.
	pid: Option<u32>,
}

impl std::fmt::Debug for Killer {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		write!(f, "herdr::Killer({})", self.address)
	}
}

impl ChildKiller for Killer {
	fn kill(&mut self) -> std::io::Result<()> {
		// Read now, not at open: herdr may have replaced a kept terminal's
		// program since, under a new pid and so a new session.
		let pid = self
			.herdr
			.call("terminal.get", json!({ "terminal": self.address }))
			.ok()
			.and_then(|t| t["pid"].as_u64().and_then(|p| u32::try_from(p).ok()))
			.or(self.pid);
		self.herdr
			.call("terminal.kill", json!({ "terminal": self.address }))
			.map(drop)
			.map_err(|e| std::io::Error::other(format!("{e:#}")))?;
		if let Some(sid) = pid {
			end_session(sid);
		}
		Ok(())
	}

	fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
		Box::new(self.clone())
	}
}

/// What is left of session `sid`: TERM (and CONT, for a stopped job), then
/// KILL after half a second. A session id is not reused while any member is
/// alive, so only that terminal's processes match; one that ran `setsid`
/// itself has left the session and is not touched, as with a local terminal.
#[cfg(target_os = "linux")]
fn end_session(sid: u32) {
	let left = || session_members(sid);
	let signal = |pids: &[i32], sig| {
		for &pid in pids {
			// SAFETY: plain kill(2) on a pid read from /proc; a stale one fails.
			unsafe { libc::kill(pid, sig) };
		}
	};
	let pids = left();
	// herdr has ended the shell, the session's leader: a live process with its
	// pid leads a new session that reused it, and nothing here is ours.
	if pids.is_empty() || pids.contains(&(sid as i32)) {
		return;
	}
	signal(&pids, libc::SIGTERM);
	signal(&pids, libc::SIGCONT);
	let deadline = std::time::Instant::now() + Duration::from_millis(500);
	while std::time::Instant::now() < deadline {
		if left().is_empty() {
			return;
		}
		std::thread::sleep(Duration::from_millis(25));
	}
	signal(&left(), libc::SIGKILL);
}

/// shortcut: other platforms keep herdr's own kill only; herdr serves Linux
/// servers (ADR-0131), so port this if a macOS host becomes a target.
#[cfg(not(target_os = "linux"))]
fn end_session(_sid: u32) {}

/// Pids whose session (field 6 of `/proc/<pid>/stat`) is `sid`.
#[cfg(target_os = "linux")]
fn session_members(sid: u32) -> Vec<i32> {
	let Ok(dir) = std::fs::read_dir("/proc") else { return Vec::new() };
	dir.filter_map(|e| e.ok()?.file_name().to_str()?.parse::<i32>().ok())
		.filter(|pid| {
			let Ok(stat) = std::fs::read_to_string(format!("/proc/{pid}/stat")) else {
				return false;
			};
			// The command name may hold spaces and parentheses: fields follow the last ')'.
			let rest = stat.rsplit_once(')').map_or("", |(_, r)| r);
			rest.split_whitespace().nth(3).and_then(|f| f.parse::<u32>().ok()) == Some(sid)
		})
		.collect()
}

struct HerdrChild {
	killer: Killer,
	pid: Option<u32>,
	/// Behind a mutex only because `Child` must be `Sync`.
	exit: Mutex<Receiver<u32>>,
	done: Option<u32>,
}

impl std::fmt::Debug for HerdrChild {
	fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
		write!(f, "herdr::Child({})", self.killer.address)
	}
}

impl ChildKiller for HerdrChild {
	fn kill(&mut self) -> std::io::Result<()> {
		self.killer.kill()
	}

	fn clone_killer(&self) -> Box<dyn ChildKiller + Send + Sync> {
		Box::new(self.killer.clone())
	}
}

impl Child for HerdrChild {
	fn try_wait(&mut self) -> std::io::Result<Option<ExitStatus>> {
		if self.done.is_none() {
			self.done = self.exit.lock().try_recv().ok();
		}
		Ok(self.done.map(ExitStatus::with_exit_code))
	}

	fn wait(&mut self) -> std::io::Result<ExitStatus> {
		if self.done.is_none() {
			self.done = Some(self.exit.lock().recv().unwrap_or(NO_STATUS));
		}
		Ok(ExitStatus::with_exit_code(self.done.unwrap_or(NO_STATUS)))
	}

	fn process_id(&self) -> Option<u32> {
		self.pid
	}

	#[cfg(windows)]
	fn as_raw_handle(&self) -> Option<std::os::windows::io::RawHandle> {
		None
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_frame_round_trips() {
		let f = encode(7, CLOSE, b"{}");
		assert_eq!(&f[..9], &[7, 0, 0, 0, CLOSE, 2, 0, 0, 0]);
		let (channel, kind, payload) = read_frame(&mut &f[..]).unwrap().unwrap();
		assert_eq!((channel, kind, &payload[..]), (7, CLOSE, &b"{}"[..]));
		assert!(read_frame(&mut &[][..]).unwrap().is_none());
	}

	#[test]
	fn a_close_names_the_exit_code_or_the_signal() {
		assert_eq!(exit_code(br#"{"exit_code":3,"signal":null}"#), 3);
		assert_eq!(exit_code(br#"{"exit_code":null,"signal":1,"reason":"killed"}"#), 129);
		assert_eq!(exit_code(b""), NO_STATUS);
	}
}
