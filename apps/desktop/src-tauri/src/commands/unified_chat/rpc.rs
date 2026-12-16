//! Newline-delimited JSON-RPC transport for one guarded turn (F54).
use super::{attachments, Answer, Chunk, KillOnDrop, Ticket, Usage};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};
use std::collections::VecDeque;
use std::io::{BufRead, BufReader, Read, Write};
use std::process::Command;
use std::sync::mpsc::{self, Receiver, SyncSender};
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

pub(super) struct Rpc {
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
		"tool_call" => Some(("tool", "Tool call")),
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
			slot.child = Some(guard);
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
		let chunk = if kind == "text" {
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
	pub(super) fn usage(&mut self, used: u64, limit: Option<u64>) -> Result<()> {
		let usage = Usage { used, limit: limit.filter(|n| *n > 0) };
		self.answer.usage = Some(usage);
		self.send(Chunk::Usage { usage })
	}
	pub(super) fn image(&mut self, data: &str, mime: Option<&str>) -> Result<()> {
		let attachment = attachments::output(&self.answer.images, data, mime)?;
		self.answer.images.push(attachment.clone());
		self.send(Chunk::Image { attachment })
	}
	pub(super) fn next(&mut self) -> Result<Value> {
		if let Some(event) = self.early.pop_front() {
			return Ok(event);
		}
		self.receive(None)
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
					reply["id"] = id.clone();
					reply["jsonrpc"] = json!("2.0");
					self.write(reply)?;
					if method.contains("ermission") || method.contains("Approval") {
						self.emit("tool", "Permission denied by chat preview.")?;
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
							self.usage(used, update["size"].as_u64())?;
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
		self.write(json!({"jsonrpc":"2.0","id":self.seq,"method":method,"params":params}))?;
		let session = if method == "session/prompt" { params["sessionId"].as_str() } else { None };
		let mut bytes = 0;
		loop {
			let v = self.receive(session)?;
			if v["id"].as_u64() != Some(self.seq) {
				// Codex can send notifications before turn/start confirms the turn id.
				if method == "turn/start"
					&& v["params"]["threadId"] == params["threadId"]
					&& matches!(
						v["method"].as_str(),
						Some(
							"thread/tokenUsage/updated"
								| "item/started" | "item/completed"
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
				bail!("CLI refused {method}. Check your login, quota and model selection.")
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
		assert_eq!(acp_chunk(&event, Some("active")), Some(("tool", "Tool call")));
	}

	fn test_rpc() -> (Rpc, Receiver<Value>, SyncSender<Value>) {
		let (input, rx) = mpsc::sync_channel(1);
		let (tx, output) = mpsc::sync_channel(4);
		let rpc = Rpc {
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
			.unwrap();
		}
		tx.send(json!({"id":1,"result":{"stopReason":"end_turn"}})).unwrap();
		rpc.request("session/prompt", json!({"sessionId":"main"})).unwrap();
		let usage = rpc.answer.usage.expect("provider-reported context");
		assert_eq!((usage.used, usage.limit), (1234, Some(128000)));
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
			tx.send(json!({"method":method,"params":{"threadId":thread}})).unwrap();
		}
		tx.send(json!({"id":1,"result":{"turn":{"id":"a"}}})).unwrap();
		rpc.request("turn/start", json!({"threadId":"t"})).unwrap();
		assert_eq!(rpc.next().unwrap()["method"], "item/agentMessage/delta");
		assert_eq!(rpc.next().unwrap()["method"], "turn/completed");
		assert!(rpc.early.is_empty());
	}
	#[test]
	fn permission_requests_are_never_granted() {
		assert_eq!(deny("session/request_permission")["result"]["outcome"]["outcome"], "cancelled");
		assert_eq!(deny("item/commandExecution/requestApproval")["result"]["decision"], "decline");
		assert_eq!(deny("item/permissions/requestApproval")["result"]["permissions"], json!({}));
		assert!(deny("fs/write_text_file").get("error").is_some());
	}
}
