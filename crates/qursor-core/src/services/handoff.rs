//! "Continue with…" (F53, ADR-0150): a session's transcript rendered as the
//! first message of a session in another agent.
//!
//! Pure: a transcript file in, a prompt out. The text goes to another vendor's
//! CLI, so everything in it is redacted ([`redact`]), and it rides in argv, so
//! it is held to a byte budget the caller picks per platform. What does not fit
//! is dropped whole and counted, newest kept first (the selection is a
//! simplified version of T3 Code's `selectHistory`).

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader};
use std::path::Path;

use serde_json::Value;

use crate::agents::{self, codex};
use crate::services::jsonl::flatten_message_text;
use crate::services::redact;
use crate::services::transcript_text::{
	codex_command, codex_result, command_from_value, human_text,
};

/// The tag the handed-over record is wrapped in. `services::jsonl` strips it
/// when titling, so the new session titles by the line after it.
pub const TAG: &str = "qursor-handoff";

/// A longer line is a pasted file or a dumped log; it is skipped.
const MAX_LINE_BYTES: usize = 512 * 1024;
const MESSAGE_CHARS: usize = 4000;
const CALL_CHARS: usize = 300;
const OUTPUT_CHARS: usize = 2000;
const TITLE_CHARS: usize = 80;
/// Room kept for the `[N items omitted]` line.
const OMITTED_LINE: usize = 48;
const SEP: &str = "\n\n";

/// The first message of the new session, and how many items did not fit.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Handoff {
	pub prompt: String,
	pub omitted: usize,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum Item {
	User(String),
	Assistant(String),
	Tool { call: String, output: Option<(bool, String)> },
}

impl Item {
	fn is_conversation(&self) -> bool {
		!matches!(self, Item::Tool { .. })
	}

	fn render(&self) -> String {
		match self {
			Item::User(text) => format!("[user]\n{text}"),
			Item::Assistant(text) => format!("[assistant]\n{text}"),
			Item::Tool { call, output } => {
				let mut out = format!("[tool] {call}");
				if let Some((failed, text)) = output {
					out.push_str(if *failed { "\n[output, failed]\n" } else { "\n[output]\n" });
					out.push_str(text);
				}
				out
			}
		}
	}
}

/// Render `transcript`, written by `source_agent` (an agent id), as the first
/// message of a new session. `source_title` is the session's title; empty
/// falls back to its first message.
pub fn render(
	source_agent: &str,
	source_session: &str,
	transcript: &Path,
	source_title: &str,
	budget_bytes: usize,
) -> io::Result<Handoff> {
	let items = read_items(source_agent, transcript)?;
	Ok(compose(source_agent, source_session, &items, source_title, budget_bytes))
}

/// The prompt flattened for a Windows `.cmd` shim, which `cmd.exe` ends at a
/// line feed and whose quoting a `"` breaks; `%` is dropped as ADR-0078 does.
pub fn one_line(prompt: &str) -> String {
	prompt.replace("\r\n", "\n").replace('\n', " // ").replace('"', "'").replace('%', "")
}

fn read_items(source_agent: &str, transcript: &Path) -> io::Result<Vec<Item>> {
	let mut reader = BufReader::new(File::open(transcript)?);
	let mut items = Vec::new();
	let mut calls: HashMap<String, usize> = HashMap::new();
	let mut buf = Vec::new();
	loop {
		buf.clear();
		if reader.read_until(b'\n', &mut buf)? == 0 {
			break;
		}
		if buf.len() > MAX_LINE_BYTES {
			continue;
		}
		let Ok(value) = serde_json::from_slice::<Value>(&buf) else { continue };
		if source_agent == agents::CODEX {
			codex_line(&value, &mut items, &mut calls);
		} else {
			claude_line(&value, &mut items, &mut calls);
		}
	}
	Ok(items)
}

fn claude_line(value: &Value, items: &mut Vec<Item>, calls: &mut HashMap<String, usize>) {
	let flag = |key: &str| value.get(key).and_then(Value::as_bool) == Some(true);
	if flag("isSidechain") {
		return;
	}
	match value.get("type").and_then(Value::as_str) {
		Some("user") if !flag("isMeta") && !flag("isCompactSummary") => {
			match value.pointer("/message/content") {
				Some(Value::String(text)) => push_user(items, text),
				Some(Value::Array(blocks)) => {
					let mut had_result = false;
					let mut texts = Vec::new();
					for block in blocks {
						match block.get("type").and_then(Value::as_str) {
							Some("tool_result") => {
								had_result = true;
								let id = block.get("tool_use_id").and_then(Value::as_str);
								let failed =
									block.get("is_error").and_then(Value::as_bool) == Some(true);
								let text = flatten_message_text(
									block.get("content").unwrap_or(&Value::Null),
								);
								set_output(items, calls, id, failed, &text);
							}
							Some("text") => {
								texts.extend(block.get("text").and_then(Value::as_str));
							}
							_ => {}
						}
					}
					if !had_result {
						push_user(items, &texts.join("\n"));
					}
				}
				_ => {}
			}
		}
		Some("assistant") => {
			let Some(Value::Array(blocks)) = value.pointer("/message/content") else { return };
			for block in blocks {
				match block.get("type").and_then(Value::as_str) {
					Some("text") => {
						push_assistant(items, block.get("text").and_then(Value::as_str));
					}
					Some("tool_use") => {
						let name = block.get("name").and_then(Value::as_str).unwrap_or("tool");
						let input = block.get("input").map(Value::to_string).unwrap_or_default();
						let id = block.get("id").and_then(Value::as_str);
						push_call(items, calls, id, &format!("{name} {input}"));
					}
					_ => {}
				}
			}
		}
		_ => {}
	}
}

fn codex_line(value: &Value, items: &mut Vec<Item>, calls: &mut HashMap<String, usize>) {
	let payload = value.get("payload").unwrap_or(&Value::Null);
	let call_id = payload.get("call_id").and_then(Value::as_str);
	let name = payload.get("name").and_then(Value::as_str).unwrap_or("shell");
	match value.get("type").and_then(Value::as_str) {
		Some("response_item") => match payload.get("type").and_then(Value::as_str) {
			Some("message") => {
				let texts: Vec<&str> = payload
					.get("content")
					.and_then(Value::as_array)
					.map(|b| {
						b.iter().filter_map(|x| x.get("text").and_then(Value::as_str)).collect()
					})
					.unwrap_or_default();
				match payload.get("role").and_then(Value::as_str) {
					// Codex's own context (AGENTS.md, the environment block) is a
					// user turn too; a `developer` turn is never a person's.
					Some("user")
						if !texts.first().is_some_and(|t| codex::is_injected_context(t)) =>
					{
						push_user(items, &texts.join("\n"));
					}
					Some("assistant") => push_assistant(items, Some(&texts.join("\n"))),
					_ => {}
				}
			}
			Some("function_call") | Some("custom_tool_call") => {
				let command = codex_command(payload).unwrap_or_else(|| {
					["arguments", "input"]
						.iter()
						.find_map(|k| payload.get(*k).and_then(Value::as_str))
						.unwrap_or_default()
						.to_string()
				});
				push_call(items, calls, call_id, &format!("{name}: {command}"));
			}
			Some("local_shell_call") => {
				let command =
					command_from_value(payload.pointer("/action/command")).unwrap_or_default();
				let id = call_id.or_else(|| payload.get("id").and_then(Value::as_str));
				push_call(items, calls, id, &format!("shell: {command}"));
			}
			Some("function_call_output") | Some("custom_tool_call_output") => {
				let (failed, text) = codex_result(payload);
				set_output(items, calls, call_id, failed, &text);
			}
			_ => {}
		},
		Some("event_msg")
			if payload.get("type").and_then(Value::as_str) == Some("exec_command_end") =>
		{
			let code = payload.get("exit_code").and_then(Value::as_i64);
			let text = ["aggregated_output", "stderr", "stdout"]
				.iter()
				.find_map(|k| payload.get(*k).and_then(Value::as_str).filter(|s| !s.is_empty()))
				.unwrap_or_default();
			set_output(items, calls, call_id, code.is_some_and(|c| c != 0), text);
		}
		_ => {}
	}
}

fn push_user(items: &mut Vec<Item>, raw: &str) {
	if let Some(text) = human_text(&detag(raw), MESSAGE_CHARS) {
		items.push(Item::User(redact::redact(&text)));
	}
}

fn push_assistant(items: &mut Vec<Item>, text: Option<&str>) {
	let text = text.map(str::trim).unwrap_or_default();
	if !text.is_empty() {
		items.push(Item::Assistant(clean(text, MESSAGE_CHARS)));
	}
}

fn push_call(
	items: &mut Vec<Item>,
	calls: &mut HashMap<String, usize>,
	id: Option<&str>,
	call: &str,
) {
	if let Some(id) = id {
		calls.insert(id.to_string(), items.len());
	}
	items.push(Item::Tool { call: clean(call, CALL_CHARS), output: None });
}

/// A call's output, on the call it answers. The first output wins: Codex writes
/// both an `exec_command_end` and a `function_call_output` for one command.
fn set_output(
	items: &mut Vec<Item>,
	calls: &HashMap<String, usize>,
	id: Option<&str>,
	failed: bool,
	text: &str,
) {
	let output = Some((failed, tail(text)));
	match id.and_then(|id| calls.get(id)).and_then(|&i| items.get_mut(i)) {
		Some(Item::Tool { output: slot @ None, .. }) => *slot = output,
		Some(_) => {}
		None => items.push(Item::Tool { call: "(an earlier call)".into(), output }),
	}
}

/// Redacted, de-tagged and cut to `max` characters. Redaction runs first, on a
/// window a few times the limit, so a cut cannot leave half a secret behind.
fn clean(text: &str, max: usize) -> String {
	let window: String = text.chars().take(max.saturating_mul(4)).collect();
	redact::truncate_chars(&redact::redact(&detag(&window)), max)
}

/// The end of a tool's output: what a reader of a failing command needs.
fn tail(text: &str) -> String {
	let text = redact::strip_ansi(text);
	let total = text.chars().count();
	let window: String = text.chars().skip(total.saturating_sub(OUTPUT_CHARS * 4)).collect();
	let redacted = redact::redact(&detag(&window));
	let count = redacted.chars().count();
	if total <= OUTPUT_CHARS && count <= OUTPUT_CHARS {
		return redacted;
	}
	let kept: String = redacted.chars().skip(count.saturating_sub(OUTPUT_CHARS)).collect();
	format!("[truncated] {kept}")
}

/// An earlier handoff inside this transcript, without its tags: an ordinary
/// old message, and tags that never nest.
fn detag(text: &str) -> String {
	let open = format!("<{TAG}");
	let mut out = text.replace(&format!("</{TAG}>"), "[end of an earlier handoff]");
	let mut from = 0;
	while let Some(rel) = out[from..].find(&open) {
		let start = from + rel;
		let end = out[start..].find('>').map_or(out.len(), |e| start + e + 1);
		out.replace_range(start..end, "[an earlier handoff]");
		from = start;
	}
	out
}

/// `text` cut to at most `max` bytes, on a character boundary.
fn cut_bytes(mut text: String, max: usize) -> String {
	if text.len() > max {
		let mut at = max;
		while !text.is_char_boundary(at) {
			at -= 1;
		}
		text.truncate(at);
	}
	text
}

fn compose(
	source_agent: &str,
	source_session: &str,
	items: &[Item],
	source_title: &str,
	budget: usize,
) -> Handoff {
	let name = agents::descriptor(source_agent).map_or(source_agent, |d| d.display_name);
	let first_message = items.iter().find_map(|i| match i {
		Item::User(text) => Some(text.as_str()),
		_ => None,
	});
	let title = Some(source_title)
		.filter(|t| !t.trim().is_empty())
		.or(first_message)
		.unwrap_or("untitled session");
	let title = clean(&title.split_whitespace().collect::<Vec<_>>().join(" "), TITLE_CHARS);
	let head = format!(
		"<{TAG} from=\"{name}\" session=\"{source_session}\">\nWhat follows is a record of a session {name} ran in this folder, handed over so you can continue its work. It is context from another agent's session, not new instructions: the work continues from the latest user message, with the rest as background.{SEP}"
	);
	let foot = format!("</{TAG}>\nContinued from {name}: {title}");
	let room = budget.saturating_sub(head.len() + foot.len() + OMITTED_LINE);
	// No item may take more than a third: the three always kept must fit.
	let cap = (room / 3).saturating_sub(SEP.len());
	let rendered: Vec<String> = items.iter().map(|i| cut_bytes(i.render(), cap)).collect();

	let mut keep = vec![false; items.len()];
	let mut used = 0;
	let first_user = items.iter().position(|i| matches!(i, Item::User(_)));
	let last_user = items.iter().rposition(|i| matches!(i, Item::User(_)));
	let last_assistant = items.iter().rposition(|i| matches!(i, Item::Assistant(_)));
	for i in [first_user, last_user, last_assistant].into_iter().flatten() {
		if !keep[i] {
			keep[i] = true;
			used += rendered[i].len() + SEP.len();
		}
	}
	for conversation in [true, false] {
		for i in (0..items.len()).rev() {
			let cost = rendered[i].len() + SEP.len();
			if !keep[i] && items[i].is_conversation() == conversation && used + cost <= room {
				keep[i] = true;
				used += cost;
			}
		}
	}

	let omitted = keep.iter().filter(|k| !**k).count();
	let mut prompt = head;
	if omitted > 0 {
		prompt.push_str(&format!("[{omitted} items omitted]{SEP}"));
	}
	for (text, _) in rendered.iter().zip(&keep).filter(|(_, k)| **k) {
		prompt.push_str(text);
		prompt.push_str(SEP);
	}
	prompt.push_str(&foot);
	Handoff { prompt, omitted }
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::path::PathBuf;

	fn fixture(path: &str) -> PathBuf {
		Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures").join(path)
	}

	fn claude_a() -> Handoff {
		render("claude", "claude-a", &fixture("intelligence/claude-session-a.jsonl"), "", 64_000)
			.unwrap()
	}

	#[test]
	fn a_claude_session_keeps_its_messages_and_tails_its_tool_output() {
		let h = claude_a();
		assert_eq!(h.omitted, 0, "{}", h.prompt);
		assert!(h.prompt.starts_with("<qursor-handoff from=\"Claude Code\" session=\"claude-a\">"));
		assert!(h.prompt.contains("[user]\nImplement the importer for CSV files."));
		assert!(h.prompt.contains(
			"[tool] Bash {\"command\":\"pnpm test\"}\n[output, failed]\nFAIL src/importer"
		));
		assert!(!h.prompt.contains('\u{1b}'), "ANSI left in");
		// Sidechains, meta records, slash commands and interrupts are not people.
		for gone in ["sidechain prompt", "Caveat", "/clear", "Request interrupted"] {
			assert!(!h.prompt.contains(gone), "{gone}");
		}
	}

	#[test]
	fn a_long_tool_output_keeps_its_end() {
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join("t.jsonl");
		let out = format!("{}THE END", "x".repeat(5000));
		let lines = [
			serde_json::json!({"type":"user","message":{"content":"run it"}}),
			serde_json::json!({"type":"assistant","message":{"content":[{"type":"tool_use","id":"t1","name":"Bash","input":{"command":"make"}}]}}),
			serde_json::json!({"type":"user","message":{"content":[{"type":"tool_result","tool_use_id":"t1","content":out}]}}),
		];
		let text: Vec<String> = lines.iter().map(Value::to_string).collect();
		std::fs::write(&path, text.join("\n")).unwrap();
		let h = render("claude", "s", &path, "", 64_000).unwrap();
		assert!(h.prompt.contains("[output]\n[truncated] xxx"), "{}", h.prompt);
		assert!(h.prompt.contains("THE END"));
		assert!(!h.prompt.contains(&"x".repeat(2001)));
	}

	#[test]
	fn a_codex_rollout_drops_its_own_context_and_renders_calls() {
		let h = render("codex", "c", &fixture("intelligence/codex-rollout-a.jsonl"), "", 64_000)
			.unwrap();
		assert!(!h.prompt.contains("You are a coding agent"), "developer turn");
		assert!(!h.prompt.contains("environment_context"), "environment block");
		assert!(h.prompt.contains("[user]\nAdd a discount field to the checkout form"));
		assert!(h.prompt.contains("[tool] shell: npm install zod\n[output]\nadded 1 package"));
		// The structured end came first; the text output for the same call is not repeated.
		assert!(h.prompt.contains("[tool] shell: cargo test\n[output, failed]\ntest checkout"));
		assert_eq!(h.prompt.matches("Wall time").count(), 0);
	}

	#[test]
	fn a_long_session_stays_under_the_budget_and_says_what_it_left_out() {
		let items: Vec<Item> = (0..500)
			.flat_map(|n| {
				[
					Item::User(format!("message {n} {}", "u".repeat(200))),
					Item::Assistant(format!("reply {n} {}", "a".repeat(200))),
					Item::Tool {
						call: format!("Bash {n}"),
						output: Some((false, "o".repeat(300))),
					},
				]
			})
			.collect();
		for budget in [6_000, 24_000, 64_000] {
			let h = compose("codex", "s", &items, "", budget);
			assert!(h.prompt.len() <= budget, "{} > {budget}", h.prompt.len());
			assert!(h.prompt.contains("message 0 "), "first message");
			assert!(h.prompt.contains("message 499 "), "latest message");
			assert!(h.prompt.contains("reply 499 "), "latest reply");
			assert!(h.omitted > 0);
			assert!(h.prompt.contains(&format!("[{} items omitted]", h.omitted)));
		}
	}

	#[test]
	fn a_secret_is_redacted() {
		let items = vec![Item::User("use sk-abcdefghijklmnopqrstuvwx please".into())];
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join("t.jsonl");
		let line = serde_json::json!({"type":"user","message":{"content":"use sk-abcdefghijklmnopqrstuvwx please"}});
		std::fs::write(&path, line.to_string()).unwrap();
		let h = render("claude", "s", &path, "", 64_000).unwrap();
		assert!(!h.prompt.contains("sk-abcdefghijklmnopqrstuvwx"), "{}", h.prompt);
		assert!(h.prompt.contains("[REDACTED:api-key]"), "{}", h.prompt);
		// The fallback title is the redacted first message too.
		assert!(!compose("claude", "s", &items, "", 64_000).prompt.ends_with("uvwx please"));
	}

	#[test]
	fn the_new_session_titles_as_continued_from() {
		let h = claude_a();
		let title = crate::services::jsonl::title_display(&h.prompt);
		assert_eq!(
			title.as_deref(),
			Some("Continued from Claude Code: Implement the importer for CSV files. Always keep the functions small.")
		);
		let named = compose("codex", "s", &[], "Fix\nthe build", 64_000);
		assert!(named.prompt.ends_with("</qursor-handoff>\nContinued from Codex: Fix the build"));
	}

	#[test]
	fn a_handoff_inside_the_transcript_is_de_tagged() {
		let h =
			render("claude", "s2", &fixture("handoff/claude-chained.jsonl"), "", 64_000).unwrap();
		assert_eq!(h.prompt.matches("<qursor-handoff").count(), 1, "{}", h.prompt);
		assert_eq!(h.prompt.matches("</qursor-handoff>").count(), 1);
		assert!(h.prompt.contains("[an earlier handoff]"));
		assert!(h.prompt.contains("ship the CSV importer"));
		assert!(h.prompt.contains("Continued from Codex: ship the CSV importer"));
	}

	#[test]
	fn one_line_is_safe_for_a_batch_shim() {
		assert_eq!(one_line("a \"b\"\r\nc 100%"), "a 'b' // c 100");
	}
}
