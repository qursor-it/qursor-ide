//! A streamable-HTTP MCP endpoint, one per session (ADR-0029).
//!
//! **Why HTTP and not the WebSocket next door.** The bridge's transport is
//! `ws-ide`, which the CLI accepts only from its own `~/.claude/ide/` discovery
//! — handed the same config through `--mcp-config` it never dials at all
//! (observed, 2.1.251). `http` is the transport a plain MCP server is registered
//! with, and a plain server is the only kind whose tools reach the model.
//!
//! **Why hand-rolled and not axum.** ADR-0017 § 4 rejected axum for the bridge
//! because it drags hyper and tower in for one endpoint serving no HTTP; this
//! endpoint serves HTTP, but it serves two routes (`/mcp` and `/hooks`), one method and one
//! content type, to one client, on loopback. The parser below is smaller than
//! the dependency, and — like the bridge — its correctness is a security
//! property, so being readable in one file is worth more than being general.
//!
//! What is here is the transport and the door: bind, authenticate, and hand
//! whole messages to a `handler`. What they *mean* is [`super::tools`]'s problem.

use std::net::{Ipv4Addr, SocketAddr, TcpListener as StdTcpListener};
use std::sync::Arc;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tracing::{debug, warn};

use crate::error::{AppError, AppResult};

/// Turns one request message into an optional reply. `None` for a notification.
pub type Handler = Arc<dyn Fn(&str) -> Option<String> + Send + Sync>;

/// Receives one Claude Code hook payload. Nothing is replied: a hook that wants
/// to block would answer in its body, and ours only observe.
pub type HookHandler = Arc<dyn Fn(&str) + Send + Sync>;

/// A body larger than this is refused unread.
///
/// A `tools/call` carrying a routine prompt is the biggest thing that arrives,
/// and the store caps that at 8 KB. This is generous against that and small
/// enough that a malformed `Content-Length` cannot make us allocate.
const MAX_BODY: usize = 256 * 1024;

/// Given by the CLI as `Authorization: Bearer <token>`, from the `headers` block
/// of the config we hand it at spawn.
const BEARER: &str = "bearer ";

/// A live tool server for one session. Dropping it stops the listener.
pub struct AgentToolsServer {
	addr: SocketAddr,
	token: String,
	task: tokio::task::JoinHandle<()>,
}

impl AgentToolsServer {
	/// Bind and start accepting.
	///
	/// **Bound synchronously**, before anything is spawned: the port has to be
	/// known to write the `--mcp-config` argument, and a bind failure has to
	/// reach the caller rather than disappearing into a task nobody awaits. Port
	/// 0 lets the OS choose, so nothing here collides with a second factorai.
	pub fn start(handler: Handler, hooks: Option<HookHandler>) -> AppResult<Self> {
		Self::start_at(None, handler, hooks)
	}

	/// [`Self::start`] on a given port and token: an agent that outlived its
	/// core (ADR-0131) still has them in its `--mcp-config` or environment.
	pub fn start_at(
		at: Option<(u16, String)>,
		handler: Handler,
		hooks: Option<HookHandler>,
	) -> AppResult<Self> {
		let (port, token) = match at {
			Some((port, token)) => (port, Some(token)),
			None => (0, None),
		};
		let std_listener = StdTcpListener::bind(SocketAddr::from((Ipv4Addr::LOCALHOST, port)))
			.map_err(|e| AppError::Io(format!("binding the agent tool server: {e}")))?;
		std_listener
			.set_nonblocking(true)
			.map_err(|e| AppError::Io(format!("agent tool socket: {e}")))?;
		let addr = std_listener
			.local_addr()
			.map_err(|e| AppError::Io(format!("agent tool socket: {e}")))?;

		// The same shape of secret the bridge mints, and for the same reason it
		// is not the real boundary: anything running as this user can read the
		// argv we put it in. What holds is the scope baked into the tools.
		let token = token.unwrap_or_else(|| uuid::Uuid::new_v4().simple().to_string());
		let accept_token = token.clone();

		let task = tokio::spawn(async move {
			let listener = match TcpListener::from_std(std_listener) {
				Ok(l) => l,
				Err(e) => {
					warn!(error = %e, "agent tool server could not adopt its listener");
					return;
				}
			};
			loop {
				let Ok((stream, peer)) = listener.accept().await else { return };
				let token = accept_token.clone();
				let handler = handler.clone();
				let hooks = hooks.clone();
				tokio::spawn(async move {
					if let Err(e) = serve(stream, token, handler, hooks).await {
						debug!(%peer, error = %e, "agent tool connection ended");
					}
				});
			}
		});

		debug!(port = addr.port(), "agent tool server listening");
		Ok(Self { addr, token, task })
	}

	pub fn port(&self) -> u16 {
		self.addr.port()
	}

	pub fn token(&self) -> &str {
		&self.token
	}

	/// The `--mcp-config` value handed to `claude` at spawn.
	///
	/// **Inline JSON rather than a file**, because the config is per session and
	/// dies with it: a file would have to be written somewhere, cleaned up on a
	/// `SIGKILL`, and would put the token on disk for no gain over argv, which
	/// any process running as this user can already read.
	///
	/// **Never with `--strict-mcp-config`.** That flag would make ours the *only*
	/// MCP servers the session has, silently dropping every server the user
	/// configured. Merging is the whole point.
	pub fn mcp_config_arg(&self) -> String {
		serde_json::json!({
			"mcpServers": {
				super::tools::SERVER_NAME: {
					"type": "http",
					"url": format!("http://127.0.0.1:{}/mcp", self.port()),
					"headers": { "Authorization": format!("Bearer {}", self.token) },
				}
			}
		})
		.to_string()
	}
}

impl Drop for AgentToolsServer {
	fn drop(&mut self) {
		self.task.abort();
		debug!(port = self.port(), "agent tool server stopped");
	}
}

/// One connection. The CLI reuses it across `initialize`, `tools/list` and every
/// `tools/call`, so this loops rather than answering once.
async fn serve(
	mut stream: TcpStream,
	token: String,
	handler: Handler,
	hooks: Option<HookHandler>,
) -> std::io::Result<()> {
	let mut buf = Vec::new();
	loop {
		let Some(request) = read_request(&mut stream, &mut buf).await? else { return Ok(()) };

		if !authorised(&request.authorization, &token) {
			warn!("agent tool server rejected a request with a bad or missing token");
			write_response(&mut stream, 401, "").await?;
			return Ok(());
		}

		// This endpoint has no SSE stream (ADR-0118).
		if !request.is_post {
			write_response(&mut stream, 405, "").await?;
			continue;
		}

		// Claude Code's `http` hooks, on the same door as the tools.
		if request.path == "/hooks" {
			let Some(hooks) = hooks.clone() else {
				write_response(&mut stream, 404, "").await?;
				continue;
			};
			let body = request.body;
			tokio::task::spawn_blocking(move || hooks(&body))
				.await
				.map_err(|e| std::io::Error::other(e.to_string()))?;
			write_response(&mut stream, 200, "").await?;
			continue;
		}
		if request.path != "/mcp" {
			write_response(&mut stream, 404, "").await?;
			continue;
		}

		// A frame with no `id` is a notification: acknowledged with 202 and no
		// body, which is what the MCP HTTP binding asks for.
		// Off the runtime's workers: a terminal tool waits for a remote command to
		// finish (F46), which can be minutes, and must not starve the other
		// sessions' servers in the meantime.
		let h = handler.clone();
		let body = request.body;
		let reply = tokio::task::spawn_blocking(move || h(&body))
			.await
			.map_err(|e| std::io::Error::other(e.to_string()))?;
		match reply {
			Some(reply) => write_response(&mut stream, 200, &reply).await?,
			None => write_response(&mut stream, 202, "").await?,
		}
	}
}

struct Request {
	is_post: bool,
	path: String,
	authorization: String,
	body: String,
}

/// Read one HTTP/1.1 request. `None` at a clean end of stream.
async fn read_request(
	stream: &mut TcpStream,
	buf: &mut Vec<u8>,
) -> std::io::Result<Option<Request>> {
	// Headers first, up to the blank line.
	let head_end = loop {
		if let Some(at) = find_headers_end(buf) {
			break at;
		}
		let mut chunk = [0u8; 4096];
		let n = stream.read(&mut chunk).await?;
		if n == 0 {
			return Ok(None);
		}
		buf.extend_from_slice(&chunk[..n]);
		if buf.len() > MAX_BODY {
			return Err(std::io::Error::other("request headers too large"));
		}
	};

	let head = String::from_utf8_lossy(&buf[..head_end]).to_string();
	let path = head.split_whitespace().nth(1).unwrap_or_default().to_string();
	let mut authorization = String::new();
	let mut length = 0usize;
	for line in head.split("\r\n").skip(1) {
		let Some((name, value)) = line.split_once(':') else { continue };
		match name.trim().to_ascii_lowercase().as_str() {
			"authorization" => authorization = value.trim().to_string(),
			"content-length" => length = value.trim().parse().unwrap_or(0),
			_ => {}
		}
	}
	if length > MAX_BODY {
		return Err(std::io::Error::other("request body too large"));
	}

	let body_start = head_end + 4;
	while buf.len() < body_start + length {
		let mut chunk = [0u8; 4096];
		let n = stream.read(&mut chunk).await?;
		if n == 0 {
			return Ok(None);
		}
		buf.extend_from_slice(&chunk[..n]);
	}
	let body = String::from_utf8_lossy(&buf[body_start..body_start + length]).to_string();
	// Keep whatever the client pipelined behind this request.
	buf.drain(..body_start + length);
	Ok(Some(Request { is_post: head.starts_with("POST "), path, authorization, body }))
}

fn find_headers_end(buf: &[u8]) -> Option<usize> {
	buf.windows(4).position(|w| w == b"\r\n\r\n")
}

async fn write_response(stream: &mut TcpStream, status: u16, body: &str) -> std::io::Result<()> {
	let reason = match status {
		200 => "OK",
		202 => "Accepted",
		401 => "Unauthorized",
		404 => "Not Found",
		405 => "Method Not Allowed",
		_ => "Error",
	};
	// `Content-Length` on every response including the empty ones, so the client
	// can keep the connection and does not wait for a close that is not coming.
	let allow = if status == 405 { "Allow: POST\r\n" } else { "" };
	let head = format!(
		"HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\n\
		 Content-Length: {}\r\nConnection: keep-alive\r\n{allow}\r\n",
		body.len()
	);
	stream.write_all(head.as_bytes()).await?;
	stream.write_all(body.as_bytes()).await?;
	stream.flush().await
}

/// `Authorization: Bearer <token>`, compared in constant time.
///
/// The scheme is matched case-insensitively because HTTP says so; the token is
/// not.
fn authorised(header: &str, expected: &str) -> bool {
	if header.len() < BEARER.len() || !header[..BEARER.len()].eq_ignore_ascii_case(BEARER) {
		return false;
	}
	tokens_match(header[BEARER.len()..].trim(), expected)
}

/// Constant time over equal-length inputs. Length is compared first and leaks
/// only the length, which is fixed for every token we mint.
pub(crate) fn tokens_match(presented: &str, expected: &str) -> bool {
	let (a, b) = (presented.as_bytes(), expected.as_bytes());
	if a.len() != b.len() {
		return false;
	}
	let mut diff = 0u8;
	for (x, y) in a.iter().zip(b) {
		diff |= x ^ y;
	}
	diff == 0
}

#[cfg(test)]
mod tests {
	use std::io::{Read, Write};
	use std::net::TcpStream as StdStream;

	use super::*;

	/// Send a raw request and read the whole response. Deliberately a hand-built
	/// client: the thing under test is our parser, and a library would paper over
	/// exactly the framing mistakes it exists to catch.
	fn request(port: u16, auth: Option<&str>, body: &str) -> (u16, String) {
		request_to(port, "/mcp", auth, body)
	}

	fn request_to(port: u16, path: &str, auth: Option<&str>, body: &str) -> (u16, String) {
		let mut s = StdStream::connect(("127.0.0.1", port)).expect("connect");
		let auth = auth.map(|t| format!("Authorization: {t}\r\n")).unwrap_or_default();
		let req = format!(
			"POST {path} HTTP/1.1\r\nHost: 127.0.0.1\r\n{auth}Content-Type: application/json\r\n\
			 Content-Length: {}\r\n\r\n{body}",
			body.len()
		);
		s.write_all(req.as_bytes()).unwrap();
		s.flush().unwrap();
		Replies::on(&mut s).next()
	}

	/// Replies read off one connection, in order.
	///
	/// **Stateful on purpose.** A reply is framed by `Content-Length` inside a
	/// byte stream, not delivered as its own packet, so two pipelined replies
	/// routinely arrive in a single `read`. A helper that parsed the first and
	/// dropped the rest of its buffer would then block forever waiting for bytes
	/// it had already thrown away — which is what the previous one did, and it
	/// hung `a_body_longer_than_it_claims_does_not_hang_the_next_request` for
	/// exactly as often as the kernel happened to coalesce the two writes.
	/// Leftover bytes stay in `buf` and answer the next call.
	struct Replies<'a> {
		stream: &'a mut StdStream,
		buf: Vec<u8>,
	}

	impl<'a> Replies<'a> {
		fn on(stream: &'a mut StdStream) -> Self {
			// A read that never returns would hang the whole suite with no name on
			// it; this fails the one test instead. Generous, because it is a
			// backstop and not a latency assertion.
			stream
				.set_read_timeout(Some(std::time::Duration::from_secs(10)))
				.expect("set read timeout");
			Self { stream, buf: Vec::new() }
		}

		/// Write a request onto the same connection. Here rather than on the
		/// caller because `Replies` borrows the stream for as long as the
		/// session lasts, and a session is writes and reads interleaved.
		fn send(&mut self, req: &str) {
			self.stream.write_all(req.as_bytes()).unwrap();
			self.stream.flush().unwrap();
		}

		/// The next whole reply, reading more bytes only when the buffer has none.
		fn next(&mut self) -> (u16, String) {
			loop {
				if let Some(reply) = self.take_framed() {
					return reply;
				}
				let mut chunk = [0u8; 1024];
				match self.stream.read(&mut chunk) {
					Ok(0) => return (0, String::new()),
					Ok(n) => self.buf.extend_from_slice(&chunk[..n]),
					Err(e) => panic!("reading a reply: {e}"),
				}
			}
		}

		/// One reply, if `buf` already holds a whole one — head, blank line and
		/// as many body bytes as `Content-Length` claims. Framed over bytes
		/// rather than a lossy string so an index can never land mid-character.
		fn take_framed(&mut self) -> Option<(u16, String)> {
			let head_end = self.buf.windows(4).position(|w| w == b"\r\n\r\n")?;
			let head = String::from_utf8_lossy(&self.buf[..head_end]).into_owned();
			let len: usize = head
				.split("\r\n")
				.find_map(|l| l.strip_prefix("Content-Length: "))
				.and_then(|v| v.parse().ok())
				.unwrap_or(0);
			let body_at = head_end + 4;
			if self.buf.len() < body_at + len {
				return None;
			}
			let status = head.split_whitespace().nth(1).and_then(|c| c.parse().ok()).unwrap_or(0);
			let body = String::from_utf8_lossy(&self.buf[body_at..body_at + len]).into_owned();
			self.buf.drain(..body_at + len);
			Some((status, body))
		}
	}

	fn echo_server() -> AgentToolsServer {
		AgentToolsServer::start(
			Arc::new(|text: &str| {
				// A frame with no `id` is a notification and gets no reply, which is
				// what the 202 path is for.
				if text.contains("\"id\"") {
					Some(format!("{{\"echoed\":{}}}", text.len()))
				} else {
					None
				}
			}),
			None,
		)
		.expect("bind")
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn an_sse_probe_gets_method_not_allowed() {
		let server = echo_server();
		let mut stream = StdStream::connect(("127.0.0.1", server.port())).expect("connect");
		let mut replies = Replies::on(&mut stream);
		replies.send(&format!(
			"GET /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer {}\r\nAccept: text/event-stream\r\n\r\n",
			server.token()
		));
		assert_eq!(replies.next().0, 405);
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_request_with_the_right_token_is_answered() {
		let server = echo_server();
		let bearer = format!("Bearer {}", server.token());
		let (status, body) =
			request(server.port(), Some(&bearer), r#"{"id":1,"method":"tools/list"}"#);
		assert_eq!(status, 200);
		assert!(body.contains("echoed"), "{body}");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_bad_or_missing_token_never_reaches_the_handler() {
		// The token is not the real boundary — the scope baked into the tools is
		// (ADR-0017 § 3) — but it should still cost more than a guess, and a
		// handler that ran before the check would make it cost nothing.
		let reached = Arc::new(std::sync::atomic::AtomicBool::new(false));
		let flag = reached.clone();
		let server = AgentToolsServer::start(
			Arc::new(move |_: &str| {
				flag.store(true, std::sync::atomic::Ordering::SeqCst);
				Some("{}".to_string())
			}),
			None,
		)
		.expect("bind");

		for auth in [None, Some("Bearer wrong"), Some("Basic hunter2"), Some("")] {
			let (status, _) = request(server.port(), auth, r#"{"id":1}"#);
			assert_eq!(status, 401, "auth {auth:?} was let through");
		}
		assert!(!reached.load(std::sync::atomic::Ordering::SeqCst), "the handler ran anyway");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn the_scheme_is_case_insensitive_but_the_token_is_not() {
		let server = echo_server();
		let (ok, _) =
			request(server.port(), Some(&format!("bEaReR {}", server.token())), r#"{"id":1}"#);
		assert_eq!(ok, 200, "HTTP says the scheme is case-insensitive");
		let (bad, _) = request(
			server.port(),
			Some(&format!("Bearer {}", server.token().to_uppercase())),
			r#"{"id":1}"#,
		);
		assert_eq!(bad, 401, "the token itself is compared exactly");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_notification_is_accepted_with_no_body() {
		let server = echo_server();
		let bearer = format!("Bearer {}", server.token());
		let (status, body) = request(
			server.port(),
			Some(&bearer),
			r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
		);
		assert_eq!(status, 202);
		assert!(body.is_empty(), "{body}");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn one_connection_carries_a_whole_session() {
		// The CLI reuses the connection across `initialize`, `tools/list` and
		// every `tools/call`. A server that answered once and stopped reading
		// would look like a hang on the second call, not a failure on the first.
		let server = echo_server();
		let bearer = format!("Bearer {}", server.token());
		let mut s = StdStream::connect(("127.0.0.1", server.port())).expect("connect");
		let mut replies = Replies::on(&mut s);
		for n in 1..=3 {
			let body = format!(r#"{{"id":{n},"method":"tools/list"}}"#);
			replies.send(&format!(
				"POST /mcp HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: {bearer}\r\n\
				 Content-Length: {}\r\n\r\n{body}",
				body.len()
			));
			let (status, reply) = replies.next();
			assert_eq!(status, 200, "request {n} on the same connection");
			assert!(reply.contains("echoed"), "request {n}: {reply}");
		}
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn it_binds_loopback_and_advertises_itself_that_way() {
		let server = echo_server();
		assert_eq!(server.addr.ip().to_string(), "127.0.0.1");
		let config: serde_json::Value =
			serde_json::from_str(&server.mcp_config_arg()).expect("valid json");
		let entry = &config["mcpServers"][super::super::tools::SERVER_NAME];
		assert_eq!(entry["url"], format!("http://127.0.0.1:{}/mcp", server.port()));
		assert_eq!(entry["type"], "http");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_body_longer_than_it_claims_does_not_hang_the_next_request() {
		// `Content-Length` decides where one request ends and the next begins.
		// Reading one byte too many or too few desynchronises the connection for
		// good, which is the failure a hand-rolled parser is most likely to have.
		let server = echo_server();
		let bearer = format!("Bearer {}", server.token());
		let mut s = StdStream::connect(("127.0.0.1", server.port())).expect("connect");
		let first = r#"{"id":1,"m":"a"}"#;
		let second = r#"{"id":2,"m":"b"}"#;
		// Both requests written in one go, pipelined.
		let req = format!(
			"POST /mcp HTTP/1.1\r\nAuthorization: {bearer}\r\nContent-Length: {}\r\n\r\n{first}\
			 POST /mcp HTTP/1.1\r\nAuthorization: {bearer}\r\nContent-Length: {}\r\n\r\n{second}",
			first.len(),
			second.len()
		);
		let mut replies = Replies::on(&mut s);
		replies.send(&req);
		// Give both replies time to arrive before the first read, so the coalesced
		// case — two replies in one `read`, the one a reply-at-a-time reader loses
		// the second half of — is what every run exercises rather than what a
		// scheduling accident occasionally exercises.
		std::thread::sleep(std::time::Duration::from_millis(200));
		for n in 1..=2 {
			let (status, reply) = replies.next();
			assert_eq!(status, 200, "pipelined request {n}");
			assert!(reply.contains("echoed"), "pipelined request {n}: {reply}");
		}
	}

	/// A server whose hook handler records every body it is given.
	fn hook_server() -> (AgentToolsServer, Arc<std::sync::Mutex<Vec<String>>>) {
		let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
		let sink = seen.clone();
		let server = AgentToolsServer::start(
			Arc::new(|_: &str| Some("{}".to_string())),
			Some(Arc::new(move |body: &str| sink.lock().unwrap().push(body.to_string()))),
		)
		.expect("bind");
		(server, seen)
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_hook_with_the_right_token_reaches_the_hook_handler_and_gets_an_empty_200() {
		let (server, seen) = hook_server();
		let bearer = format!("Bearer {}", server.token());
		let body = r#"{"hook_event_name":"Stop"}"#;
		let (status, reply) = request_to(server.port(), "/hooks", Some(&bearer), body);
		assert_eq!(status, 200);
		assert!(reply.is_empty(), "{reply}");
		assert_eq!(*seen.lock().unwrap(), [body]);
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_hook_with_a_bad_token_never_reaches_the_handler() {
		let (server, seen) = hook_server();
		let (status, _) = request_to(server.port(), "/hooks", Some("Bearer wrong"), "{}");
		assert_eq!(status, 401);
		assert!(seen.lock().unwrap().is_empty(), "the hook handler ran anyway");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_hook_body_over_the_limit_is_refused() {
		let (server, seen) = hook_server();
		let bearer = format!("Bearer {}", server.token());
		let body = "x".repeat(MAX_BODY + 1);
		let mut s = StdStream::connect(("127.0.0.1", server.port())).expect("connect");
		let mut replies = Replies::on(&mut s);
		// Only the head: the limit is enforced on `Content-Length`, before the body.
		replies.send(&format!(
			"POST /hooks HTTP/1.1\r\nAuthorization: {bearer}\r\nContent-Length: {}\r\n\r\n",
			body.len()
		));
		assert_eq!(replies.next().0, 0, "the connection should be closed with no reply");
		assert!(seen.lock().unwrap().is_empty(), "the hook handler ran anyway");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn an_unknown_path_is_404() {
		let (server, _) = hook_server();
		let bearer = format!("Bearer {}", server.token());
		let (status, _) = request_to(server.port(), "/elsewhere", Some(&bearer), r#"{"id":1}"#);
		assert_eq!(status, 404);
		let no_hooks = AgentToolsServer::start(Arc::new(|_: &str| None), None).expect("bind");
		let bearer = format!("Bearer {}", no_hooks.token());
		let (status, _) = request_to(no_hooks.port(), "/hooks", Some(&bearer), "{}");
		assert_eq!(status, 404, "no hook handler, no /hooks");
	}

	#[tokio::test(flavor = "multi_thread")]
	async fn a_restarted_server_answers_on_the_old_port_and_token() {
		let first = AgentToolsServer::start(Arc::new(|_: &str| None), None).expect("bind");
		let (port, token) = (first.port(), first.token().to_string());
		drop(first);
		// The listener closes on the runtime: wait for the port to free up.
		let mut again = None;
		for _ in 0..50 {
			match AgentToolsServer::start_at(Some((port, token.clone())), Arc::new(|_| None), None)
			{
				Ok(server) => {
					again = Some(server);
					break;
				}
				Err(_) => tokio::time::sleep(std::time::Duration::from_millis(20)).await,
			}
		}
		let again = again.expect("the old port never freed up");
		assert_eq!((again.port(), again.token()), (port, token.as_str()));
		let bearer = format!("Bearer {token}");
		// 404, not 401: the old token is accepted, and there is no such path.
		let (status, _) = request_to(port, "/elsewhere", Some(&bearer), "{}");
		assert_eq!(status, 404);
	}
}
