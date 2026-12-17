//! Newline-delimited JSON-RPC transport for one guarded turn (F54).
use super::{attachments, permissions, Answer, Chunk, KillOnDrop, Mode, Processes, Ticket, Usage};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::Command;
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

pub(super) struct Rpc {
	pub(super) autonomous: bool,
	pub(super) mode: Mode,
	processes: Processes,
	request_id: String,
	codex_scope: Option<(String, String)>,
	input: SyncSender<Value>,
	output: Receiver<Value>,
	early: VecDeque<Value>,
	deadline: Instant,
	seq: u64,
	stream: Option<Channel<Chunk>>,
	pub(super) answer: Answer,
	size: usize,
}

fn acp_chunk<'a>(params: &'a Value, active: Option<&str>) -> Option<(&'static str, &'a str)> {
	if params["sessionId"].as_str()? != active? {
		return None;
	}
	let update = &params["update"];
	match update["sessionUpdate"].as_str()? {
		"agent_message_chunk" if update["content"]["type"] == "text" => {
			Some(("text", update["content"]["text"].as_str()?))
		}
		// Tool labels, command lines and output can contain private workspace data.
		"tool_call" => Some((
			"status",
			match update["kind"].as_str() {
				Some("read") => "Reading files",
				Some("edit") => "Editing files",
				Some("execute") => "Running a command",
				Some("search") => "Searching the workspace",
				Some("fetch") => "Fetching content",
				Some("think") => "Processing request",
				_ => "Running a tool",
			},
		)),
		"tool_call_update" => Some((
			"status",
			match update["status"].as_str() {
				Some("completed") => "Tool completed",
				Some("failed") => "Tool failed",
				Some("pending") => "Tool pending",
				_ => "Tool in progress",
			},
		)),
		"plan" => Some(("status", "Updating the plan")),
		"agent_thought_chunk" => Some(("status", "Processing request")),
		_ => None,
	}
}

fn deny(method: &str) -> Value {
	match method {
		"session/request_permission" => json!({"result":{"outcome":{"outcome":"cancelled"}}}),
		"item/commandExecution/requestApproval" | "item/fileChange/requestApproval" => {
			json!({"result":{"decision":"decline"}})
		}
		"item/permissions/requestApproval" => json!({"result":{"permissions":{},"scope":"turn"}}),
		_ => json!({"error":{"code":-32601,"message":"Unsupported client request"}}),
	}
}
impl Rpc {
	pub(super) fn start(
		mut cmd: Command,
		ticket: &Ticket,
		stream: Option<Channel<Chunk>>,
	) -> Result<Self> {
		let (mut stdin, stdout) = {
			let mut entries = ticket.processes.0.lock();
			let slot = entries.get_mut(&ticket.id).context("Chat cancelled.")?;
			ensure!(!slot.cancelled, "Chat cancelled.");
			let mut guard = KillOnDrop::new(cmd.spawn().context("Could not launch the CLI.")?);
			let pipes = (
				guard.child.stdin.take().context("Missing CLI stdin")?,
				guard.child.stdout.take().context("Missing CLI stdout")?,
			);
			*slot.child.lock() = Some(guard);
			pipes
		};
		let (input, rx) = mpsc::sync_channel::<Value>(16);
		std::thread::Builder::new().name("chat-write".into()).spawn(move || {
			for message in rx {
				if writeln!(stdin, "{message}").and_then(|_| stdin.flush()).is_err() {
					break;
				}
			}
		})?;
		let (tx, output) = mpsc::sync_channel(8);
		std::thread::Builder::new().name("chat-read".into()).spawn(move || {
			let mut reader = BufReader::new(stdout);
			loop {
				let mut line = Vec::new();
				if reader.by_ref().take(8 * 1024 * 1024).read_until(b'\n', &mut line).is_err()
					|| line.last() != Some(&b'\n')
				{
					break;
				}
				if let Ok(value) = serde_json::from_slice::<Value>(&line) {
					if tx.send(value).is_err() {
						break;
					}
				}
			}
		})?;
		Ok(Self {
			mode: ticket.mode,
			autonomous: ticket.autonomous,
			processes: ticket.processes.clone(),
			request_id: ticket.id.clone(),
			codex_scope: None,
			input,
			output,
			early: VecDeque::new(),
			seq: 0,
			deadline: Instant::now() + Duration::from_secs(if stream.is_some() { 600 } else { 35 }),
			stream,
			answer: Answer::default(),
			size: 0,
		})
	}
	pub(super) fn approve(&mut self, title: &str, detail: &str) -> Result<bool> {
		if self.mode != Mode::Auto
			|| self.stream.is_none()
			|| !permissions::displayable(title)
			|| !permissions::displayable(detail)
		{
			return Ok(false);
		}
		let (approval, rx) = self.processes.register(&self.request_id, title, detail)?;
		self.send(Chunk::Approval { approval })?;
		let left =
			self.deadline.checked_duration_since(Instant::now()).context("Approval expired.")?;
		rx.recv_timeout(left).context("Approval expired or turn stopped.")
	}
	pub(super) fn write(&self, v: Value) -> Result<()> {
		self.input.try_send(v).map_err(|_| anyhow::anyhow!("CLI input unavailable."))?;
		Ok(())
	}
	pub(super) fn emit(&mut self, kind: &'static str, text: &str) -> Result<()> {
		if text.is_empty() {
			return Ok(());
		}
		self.size += text.len();
		ensure!(self.size <= 2_000_000, "Response exceeded 2 MB.");
		let chunk = if kind == "status" {
			Chunk::Status { text: text.into() }
		} else if kind == "text" {
			self.answer.text.push_str(text);
			Chunk::Text { text: text.to_owned() }
		} else {
			Chunk::Tool { text: text.to_owned() }
		};
		self.send(chunk)
	}
	fn send(&self, chunk: Chunk) -> Result<()> {
		if let Some(stream) = &self.stream {
			stream.send(chunk).context("Chat view closed.")?;
		}
		Ok(())
	}
	pub(super) fn usage(&mut self, mut usage: Usage) -> Result<()> {
		usage.limit = usage.limit.filter(|n| *n > 0);
		self.answer.usage = Some(usage);
		self.send(Chunk::Usage { usage })
	}
	pub(super) fn image(&mut self, data: &str, mime: Option<&str>) -> Result<()> {
		let attachment = attachments::output(&self.answer.images, data, mime)?;
		self.answer.images.push(attachment.clone());
		self.send(Chunk::Image { attachment })
	}
	pub(super) fn enable_steering(&self, thread: &str, turn: &str) -> Result<()> {
		let mut slots = self.processes.0.lock();
		let slot = slots.get_mut(&self.request_id).context("Chat cancelled.")?;
		ensure!(!slot.cancelled, "Chat cancelled.");
		slot.steering = Some(super::steering::LiveTurn::new(thread, turn, self.input.clone()));
		Ok(())
	}
	pub(super) fn next(&mut self) -> Result<Value> {
		if let Some(event) = self.early.pop_front() {
			return Ok(event);
		}
		loop {
			let value = self.receive(None)?;
			if value.get("method").is_none() && value["id"].is_string() {
				if let Some(turn) = self
					.processes
					.0
					.lock()
					.get_mut(&self.request_id)
					.and_then(|slot| slot.steering.as_mut())
				{
					turn.confirm(&value, &mut self.answer.steers);
					continue;
				}
			}
			return Ok(value);
		}
	}
	fn receive(&mut self, acp_session: Option<&str>) -> Result<Value> {
		loop {
			let left =
				self.deadline.checked_duration_since(Instant::now()).context("CLI timed out.")?;
			let v = self.output.recv_timeout(left).map_err(|e| match e {
				mpsc::RecvTimeoutError::Timeout => anyhow::anyhow!("CLI timed out."),
				mpsc::RecvTimeoutError::Disconnected => {
					anyhow::anyhow!("CLI closed. Check the installed version and sign-in.")
				}
			})?;
			if let Some(method) = v["method"].as_str() {
				if let Some(id) = v.get("id") {
					let mut reply = deny(method);
					let mut allowed = false;
					if self.mode == Mode::Auto {
						if let Some(action) = permissions::proposal(
							method,
							&v["params"],
							acp_session,
							self.codex_scope.as_ref(),
						) {
							let automatic = self.autonomous
								&& method == "session/request_permission"
								&& matches!(
									v["params"]["toolCall"]["kind"].as_str(),
									Some("read" | "search" | "edit")
								);
							if automatic || self.approve(action.title, &action.detail)? {
								reply = action.grant;
								allowed = true;
							}
						}
					}
					reply["id"] = id.clone();
					reply["jsonrpc"] = json!("2.0");
					self.write(reply)?;
					if method.contains("ermission") || method.contains("Approval") {
						self.emit(
							"tool",
							if allowed { "Allowed once." } else { "Permission denied." },
						)?;
					}
					continue;
				}
				if method == "account/updated" {
					ensure!(
						v["params"]["authMode"] == "chatgpt",
						"Codex account changed. Check ChatGPT sign-in."
					);
				}
				if method == "session/update" {
					let params = &v["params"];
					if acp_session.is_none() || params["sessionId"].as_str() != acp_session {
						continue;
					}
					let update = &params["update"];
					if update["sessionUpdate"] == "usage_update" {
						if let Some(used) = update["used"].as_u64() {
							self.usage(Usage {
								used: Some(used),
								limit: update["size"].as_u64(),
								..Usage::default()
							})?;
						}
					} else if update["sessionUpdate"] == "agent_message_chunk"
						&& update["content"]["type"] == "image"
					{
						let content = &update["content"];
						self.image(
							content["data"].as_str().context("Missing inline image.")?,
							content["mimeType"].as_str(),
						)?;
					} else if let Some((kind, text)) = acp_chunk(params, acp_session) {
						self.emit(kind, text)?;
					}
					continue;
				}
			}
			return Ok(v);
		}
	}
	pub(super) fn request(&mut self, method: &str, params: Value) -> Result<Value> {
		self.seq += 1;
		let phase = match method {
			"initialize" => "Connecting to CLI",
			"account/read" => "Checking sign-in",
			"model/list" => "Loading models",
			"thread/start" | "session/new" => "Opening session",
			"session/set_config_option" => "Applying session settings",
			"thread/compact/start" => "Compacting context",
			"turn/start" | "session/prompt" => "Waiting for a response",
			_ => "Configuring session",
		};
		self.emit("status", phase)?;
		self.write(json!({"jsonrpc":"2.0","id":self.seq,"method":method,"params":params}))?;
		let session = if method == "session/prompt" { params["sessionId"].as_str() } else { None };
		let mut bytes = 0;
		loop {
			let v = self.receive(session)?;
			if v["id"].as_u64() != Some(self.seq) {
				// Codex can send notifications before acknowledging the request.
				if matches!(method, "turn/start" | "thread/compact/start")
					&& v["params"]["threadId"] == params["threadId"]
					&& matches!(
						v["method"].as_str(),
						Some(
							"thread/tokenUsage/updated"
								| "item/started"
								| "item/completed"
								| "item/agentMessage/delta"
								| "turn/completed"
						)
					) {
					bytes += serde_json::to_vec(&v)?.len();
					ensure!(
						self.early.len() < 256 && bytes <= 8 * 1024 * 1024,
						"Too many early Codex events."
					);
					self.early.push_back(v);
				}
				continue;
			}
			if v.get("error").is_some() {
				let message =
					v["error"]["message"].as_str().unwrap_or_default().to_ascii_lowercase();
				let reason = if message.contains("rate limit") || message.contains("429") {
					"Rate limit reached. Try again later."
				} else if message.contains("quota") || message.contains("credit") {
					"Check remaining quota and credits."
				} else if message.contains("auth") || message.contains("401") {
					"Check your CLI sign-in."
				} else if message.contains("timeout") || message.contains("timed out") {
					"Provider timed out. Check the connection and retry."
				} else {
					"Check your login, quota and model selection."
				};
				bail!("CLI refused {method}. {reason}")
			}
			if method == "turn/start" {
				self.codex_scope = params["threadId"]
					.as_str()
					.zip(v["result"]["turn"]["id"].as_str())
					.map(|(thread, turn)| (thread.into(), turn.into()));
			}
			return v.get("result").cloned().context("Missing CLI result.");
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	#[test]
	fn only_active_acp_messages_and_safe_tool_labels_reach_chat() {
		let mut event = json!({"sessionId":"active","update":{"sessionUpdate":"agent_message_chunk","content":{"type":"text","text":"ok"}}});
		assert_eq!(acp_chunk(&event, None), None);
		assert_eq!(acp_chunk(&event, Some("other")), None);
		assert_eq!(acp_chunk(&event, Some("active")), Some(("text", "ok")));
		event["update"] = json!({"sessionUpdate":"tool_call","kind":"private","title":"secret"});
		assert_eq!(acp_chunk(&event, Some("active")), Some(("status", "Running a tool")));
	}

	#[test]
	fn acp_progress_uses_safe_categories_without_exposing_arguments() {
		let event = json!({"sessionId":"active","update":{"sessionUpdate":"tool_call","kind":"execute","title":"secret"}});
		assert_eq!(acp_chunk(&event, Some("active")), Some(("status", "Running a command")));
		let event = json!({"sessionId":"active","update":{"sessionUpdate":"agent_thought_chunk","content":{"text":"private"}}});
		assert_eq!(acp_chunk(&event, Some("active")), Some(("status", "Processing request")));
	}
	fn test_rpc() -> (Rpc, Receiver<Value>, SyncSender<Value>) {
		let (input, rx) = mpsc::sync_channel(1);
		let (tx, output) = mpsc::sync_channel(8);
		let rpc = Rpc {
			mode: Mode::Plan,
			autonomous: false,
			processes: Processes::default(),
			request_id: String::new(),
			codex_scope: None,
			input,
			output,
			early: VecDeque::new(),
			deadline: Instant::now() + Duration::from_secs(2),
			seq: 0,
			stream: None,
			answer: Answer::default(),
			size: 0,
		};
		(rpc, rx, tx)
	}

	#[test]
	fn compact_requires_matching_item_and_completed_turn_even_before_ack() {
		for (thread, turn, status, ok) in [
			("main", "one", "completed", true),
			("other", "one", "completed", false),
			("main", "two", "completed", false),
			("main", "one", "failed", false),
		] {
			let (mut rpc, requests, events) = test_rpc();
			for (thread_id, turn_id, used) in [
				("main", "one", 200),
				("main", "one", 50),
				("other", "one", 111),
				("main", "other", 222),
			] {
				events
					.send(json!({"method":"thread/tokenUsage/updated","params":{
						"threadId":thread_id,"turnId":turn_id,"tokenUsage":{"last":{"totalTokens":used}}
					}}))
					.expect("usage");
			}
			events.send(json!({"method":"item/completed","params":{"threadId":thread,"turnId":turn,"item":{"type":"contextCompaction"}}})).expect("item");
			events.send(json!({"method":"turn/completed","params":{"threadId":"main","turn":{"id":"one","status":status}}})).expect("turn");
			events.send(json!({"id":1,"result":{}})).expect("ack");
			assert_eq!(super::super::codex::compact(&mut rpc, "main").is_ok(), ok);
			let request = requests.try_recv().expect("RPC");
			assert_eq!(request["method"], "thread/compact/start");
			assert_eq!(request["params"], json!({"threadId":"main"}));
			assert_eq!(!rpc.answer.text.is_empty(), ok);
			assert_eq!(rpc.answer.usage.and_then(|usage| usage.used), ok.then_some(50));
		}
	}

	#[test]
	fn steering_requires_matching_confirmation_and_preserves_interleaved_output() {
		let (mut rpc, requests, events) = test_rpc();
		let pool = rpc.processes.clone();
		let ticket = pool.reserve(uuid::Uuid::new_v4().to_string()).expect("reserve");
		let id = &ticket.id;
		rpc.request_id = id.clone();
		assert!(pool.steer(id, "early".into()).is_err());
		rpc.enable_steering("thread", "turn").expect("live");
		assert!(pool.steer(id, " ".into()).is_err());
		assert!(pool.steer(id, "x".repeat(64001)).is_err());
		let mut confirmation = pool.steer(id, "focus".into()).expect("send");
		assert!(pool.steer(id, "duplicate".into()).is_err());
		let request = requests.try_recv().expect("RPC");
		assert_eq!(request["method"], "turn/steer");
		assert_eq!(
			request["params"],
			json!({
				"threadId":"thread","expectedTurnId":"turn","input":[{"type":"text","text":"focus"}]
			})
		);
		let delta = json!({"method":"item/agentMessage/delta","params":{"delta":"hello"}});
		events.send(json!({"id":"other","result":{"turnId":"turn"}})).expect("other");
		events.send(delta.clone()).expect("delta");
		assert_eq!(rpc.next().expect("event"), delta);
		assert!(confirmation.try_recv().is_err());
		assert!(rpc.answer.steers.is_empty());
		events.send(json!({"id":request["id"],"result":{"turnId":"turn"}})).expect("ack");
		events.send(json!({"method":"turn/completed"})).expect("done");
		assert_eq!(rpc.next().expect("completion")["method"], "turn/completed");
		confirmation.try_recv().expect("reply").expect("confirmed");
		assert_eq!(rpc.answer.steers, "\n\nfocus");
	}

	#[test]
	fn steering_rejects_stale_or_unsupported_replies_and_cancels_on_stop() {
		let (mut rpc, requests, events) = test_rpc();
		let pool = rpc.processes.clone();
		let ticket = pool.reserve(uuid::Uuid::new_v4().to_string()).expect("reserve");
		let id = &ticket.id;
		rpc.request_id = id.clone();
		rpc.enable_steering("thread", "turn").expect("live");
		for mut response in [json!({"error":{"code":-32601}}), json!({"result":{"turnId":"wrong"}})]
		{
			let mut confirmation = pool.steer(id, "update".into()).expect("send");
			response["id"] = requests.try_recv().expect("RPC")["id"].clone();
			events.send(response).expect("reject");
			events.send(json!({"method":"item/started"})).expect("event");
			assert_eq!(rpc.next().expect("continue")["method"], "item/started");
			assert!(confirmation.try_recv().expect("reply").is_err());
			assert!(rpc.answer.steers.is_empty());
		}
		let mut confirmation = pool.steer(id, "update".into()).expect("send");
		pool.stop(id);
		assert!(matches!(
			confirmation.try_recv(),
			Err(tokio::sync::oneshot::error::TryRecvError::Closed)
		));
		assert!(pool.steer(id, "late".into()).is_err());
	}

	#[test]
	fn current_acp_session_supplies_usage_and_inline_images() {
		let (mut rpc, _rx, tx) = test_rpc();
		for (session, update) in [
			("main", json!({"sessionUpdate":"usage_update","used":1234,"size":128000})),
			("child", json!({"sessionUpdate":"usage_update","used":99})),
			(
				"main",
				json!({"sessionUpdate":"agent_message_chunk","content":{"type":"image","mimeType":"image/png","data":"iVBORw0KGgo="}}),
			),
		] {
			tx.send(
				json!({"method":"session/update","params":{"sessionId":session,"update":update}}),
			)
			.expect("queue ACP event");
		}
		tx.send(json!({"id":1,"result":{"stopReason":"end_turn"}})).expect("queue prompt response");
		rpc.request("session/prompt", json!({"sessionId":"main"})).expect("process mock prompt");
		let usage = rpc.answer.usage.expect("provider-reported context");
		assert_eq!((usage.used, usage.limit), (Some(1234), Some(128000)));
		assert_eq!(rpc.answer.images.len(), 1);
		assert_eq!(rpc.answer.images[0].mime_type, "image/png");
		assert!(rpc.answer.text.is_empty());
	}

	#[test]
	fn turn_start_preserves_early_notifications_for_the_requested_thread() {
		let (mut rpc, _rx, tx) = test_rpc();
		for (thread, method) in
			[("other", "item/completed"), ("t", "item/agentMessage/delta"), ("t", "turn/completed")]
		{
			tx.send(json!({"method":method,"params":{"threadId":thread}}))
				.expect("queue notification");
		}
		tx.send(json!({"id":1,"result":{"turn":{"id":"a"}}})).expect("queue start response");
		rpc.request("turn/start", json!({"threadId":"t"})).expect("start mock turn");
		assert_eq!(rpc.next().expect("early delta")["method"], "item/agentMessage/delta");
		assert_eq!(rpc.next().expect("early completion")["method"], "turn/completed");
		assert!(rpc.early.is_empty());
	}
	#[test]
	fn ask_rejects_all_interactive_requests() {
		let (mut rpc, _rx, _tx) = test_rpc();
		assert!(!rpc.approve("Approval", "detail").expect("Ask decision"));
	}
	#[test]
	fn automatic_acp_permissions_require_an_eligible_operation_in_the_active_session() {
		for (mode, enabled, session, kind, allowed) in [
			(Mode::Plan, true, "a", "read", false),
			(Mode::Auto, false, "a", "read", false),
			(Mode::Auto, true, "a", "read", true),
			(Mode::Auto, true, "a", "edit", true),
			(Mode::Auto, true, "b", "read", false),
			(Mode::Auto, true, "a", "delete", false),
			(Mode::Auto, true, "a", "execute", false),
		] {
			let (mut rpc, replies, events) = test_rpc();
			rpc.mode = mode;
			rpc.autonomous = enabled;
			events
				.send(json!({"id":1,"method":"session/request_permission","params":{
				"sessionId":session,"toolCall":{"title":"Action","toolCallId":"tool","kind":kind},
				"options":[{"optionId":"forever","kind":"allow_always"},{"optionId":"once","kind":"allow_once"}]
				}}))
				.expect("queue permission");
			events.send(json!({"id":2,"result":{}})).expect("queue response");
			rpc.receive(Some("a")).expect("read result");
			let reply = replies.recv().expect("decision");
			assert_eq!(reply["result"]["outcome"]["optionId"] == "once", allowed);
		}
	}
	#[test]
	fn acp_approval_round_trip_respects_the_current_turn() {
		let (mut rpc, replies, events) = test_rpc();
		let pool = Processes::default();
		let id = uuid::Uuid::new_v4().to_string();
		let _turn = pool.reserve(id.clone()).expect("reserve turn");
		rpc.mode = Mode::Auto;
		rpc.request_id = id.clone();
		rpc.processes = pool.clone();
		rpc.stream = Some(Channel::new(move |body| {
			let tauri::ipc::InvokeResponseBody::Json(body) = body else {
				panic!("Expected JSON approval")
			};
			let chunk: Value = serde_json::from_str(&body).expect("JSON chunk");
			if chunk["kind"] == "approval" {
				let approval = &chunk["approval"];
				assert_eq!(approval["requestId"], id);
				assert!(approval["detail"]
					.as_str()
					.expect("approval details")
					.contains("file.txt"));
				pool.resolve(&id, approval["approvalId"].as_str().expect("approval ID"), true)
					.expect("resolve pending request");
			} else {
				assert!(!body.contains("file.txt"));
			}
			Ok(())
		}));
		events.send(json!({
			"id":"request-1","method":"session/request_permission","params":{
				"sessionId":"a","toolCall":{"title":"Read file.txt","toolCallId":"read"},
				"options":[{"optionId":"forever","kind":"allow_always"},{"optionId":"once","kind":"allow_once"}]
			}
		})).expect("queue approval");
		events.send(json!({"id":1,"result":{}})).expect("queue response");
		rpc.receive(Some("a")).expect("read response");
		let reply = replies.recv().expect("permission reply");
		assert_eq!(reply["id"], "request-1");
		assert_eq!(reply["result"]["outcome"]["optionId"], "once");
		assert!(rpc.answer.text.is_empty());
	}

	#[test]
	fn unsupported_permission_requests_are_never_granted() {
		assert_eq!(deny("session/request_permission")["result"]["outcome"]["outcome"], "cancelled");
		assert_eq!(deny("item/commandExecution/requestApproval")["result"]["decision"], "decline");
		assert_eq!(deny("item/permissions/requestApproval")["result"]["permissions"], json!({}));
		assert!(deny("fs/write_text_file").get("error").is_some());
	}
}
