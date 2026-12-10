//! "Continue with…" (F53, ADR-0150): a session's transcript rendered as the
//! first message of a session in another agent.
//!
//! Pure: a transcript file in, a prompt out. The text goes to another vendor's
//! CLI, so everything in it is redacted ([`redact`]), and it rides in argv, so
//! it is held to a byte budget the caller picks per platform. What does not fit
//! is dropped whole and counted, newest kept first (the selection is a
//! simplified version of T3 Code's `selectHistory`).
//!
//! OpenCode's transcript is its SQLite store, not a file (ADR-0151). A handoff
//! back to an agent that already has a session in the chain carries only what
//! that session has not seen (ADR-0152): [`Since`].

use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;

use serde_json::Value;

use crate::agents::{self, codex, opencode};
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

/// How the prompt travels in argv, which decides what its size is measured as.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shape {
	/// Unix: one argument, as is. Measured in bytes.
	Plain,
	/// A Windows `.exe`: one argument of a command line, where Rust's quoting
	/// adds a `\` before each `"` and doubles the backslashes before one.
	/// Measured as the escaped length.
	WindowsExe,
	/// A Windows `.cmd`/`.bat` shim: flattened by [`one_line`] first.
	BatchShim,
}

impl Shape {
	/// The text as it will be sent.
	fn prepare(self, text: &str) -> String {
		match self {
			Shape::BatchShim => one_line(text),
			_ => text.to_string(),
		}
	}

	/// What `prepared` costs against the budget. For a `.exe`, an upper bound:
	/// at most one extra byte per `"` or `\`.
	fn cost(self, prepared: &str) -> usize {
		match self {
			Shape::WindowsExe => {
				prepared.len() + prepared.bytes().filter(|b| matches!(b, b'"' | b'\\')).count()
			}
			_ => prepared.len(),
		}
	}
}

/// A handoff back to a session that has seen part of the source (ADR-0152):
/// the source is read from `from`, a [`position`], and a handoff `target`
/// itself wrote into the source is left out.
#[derive(Debug, Clone, Copy)]
pub struct Since<'a> {
	pub from: u64,
	pub target: &'a str,
}

/// Render `transcript`, written by `source_agent` (an agent id), as the first
/// message of a new session, or with `since` as what a returning session has
/// not seen. `source_title` is the session's title; empty falls back to its
/// first message. The result, sent as `shape` says, costs at most `budget`.
/// For OpenCode, `transcript` is its database ([`opencode::database_path`]).
pub fn render(
	source_agent: &str,
	source_session: &str,
	transcript: &Path,
	source_title: &str,
	budget: usize,
	shape: Shape,
	since: Option<Since>,
) -> io::Result<Handoff> {
	let items = read_items(source_agent, transcript, source_session, since)?;
	Ok(compose(source_agent, source_session, &items, source_title, budget, shape, since.is_some()))
}

/// How far `session`'s transcript reaches now, in the unit [`Since::from`]
/// takes: a file's size for Claude and Codex, the newest part's rowid for
/// OpenCode. 0 when it cannot be read.
pub fn position(agent: &str, transcript: &Path, session: &str) -> u64 {
	if agent == agents::OPENCODE {
		opencode::position(transcript, session).map_or(0, |p| u64::try_from(p).unwrap_or(0))
	} else {
		line_end(transcript).unwrap_or(0)
	}
}

/// Just past the file's last `\n`: the length itself can fall inside a line
/// the agent is still writing, which a delta from it would drop.
fn line_end(path: &Path) -> io::Result<u64> {
	let mut file = File::open(path)?;
	let mut end = file.metadata()?.len();
	let mut buf = [0u8; 4096];
	while end > 0 {
		let start = end.saturating_sub(buf.len() as u64);
		let chunk = &mut buf[..usize::try_from(end - start).unwrap_or(0)];
		file.seek(SeekFrom::Start(start))?;
		file.read_exact(chunk)?;
		if let Some(i) = chunk.iter().rposition(|&b| b == b'\n') {
			return Ok(start + i as u64 + 1);
		}
		end = start;
	}
	Ok(0)
}

/// How every handoff's preamble starts: an agent that names its session from
/// its first message names it this, which is no title (F53 "Marker").
pub const INTRO_LEAD: &str = "What follows is ";

/// The prompt flattened for a Windows `.cmd` shim, which `cmd.exe` ends at a
/// line feed and whose quoting a `"` breaks; `%` is dropped as ADR-0078 does.
pub fn one_line(prompt: &str) -> String {
	prompt.replace("\r\n", "\n").replace('\n', " // ").replace('"', "'").replace('%', "")
}

fn read_items(
	source_agent: &str,
	transcript: &Path,
	session: &str,
	since: Option<Since>,
) -> io::Result<Vec<Item>> {
	let (from, skip) = since.map_or((0, None), |s| (s.from, Some(s.target)));
	let mut items = Vec::new();
	if source_agent == agents::OPENCODE {
		let mut after = i64::try_from(from).unwrap_or(i64::MAX);
		// Parts deleted (a revert) can take the newest below the mark: as with a
		// shrunk file, all of it is new.
		if after > opencode::position(transcript, session).map_err(io::Error::other)? {
			after = 0;
		}
		let parts =
			opencode::transcript_parts(transcript, session, after).map_err(io::Error::other)?;
		for (role, part) in &parts {
			opencode_part(role, part, &mut items, skip);
		}
		return Ok(items);
	}
	let mut file = File::open(transcript)?;
	// Shorter than the mark: the file was rewritten, so all of it is new.
	if from <= file.metadata()?.len() {
		file.seek(SeekFrom::Start(from))?;
	}
	let mut reader = BufReader::new(file);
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
			codex_line(&value, &mut items, &mut calls, skip);
		} else {
			claude_line(&value, &mut items, &mut calls, skip);
		}
	}
	Ok(items)
}

fn claude_line(
	value: &Value,
	items: &mut Vec<Item>,
	calls: &mut HashMap<String, usize>,
	skip: Option<&str>,
) {
	let flag = |key: &str| value.get(key).and_then(Value::as_bool) == Some(true);
	if flag("isSidechain") {
		return;
	}
	match value.get("type").and_then(Value::as_str) {
		Some("user") if !flag("isMeta") && !flag("isCompactSummary") => {
			match value.pointer("/message/content") {
				Some(Value::String(text)) => push_user(items, text, skip),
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
						push_user(items, &texts.join("\n"), skip);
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

fn codex_line(
	value: &Value,
	items: &mut Vec<Item>,
	calls: &mut HashMap<String, usize>,
	skip: Option<&str>,
) {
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
						push_user(items, &texts.join("\n"), skip);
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

/// One OpenCode 1.x part (`message-v2.ts`): text and tool calls; reasoning,
/// files, steps, patches, snapshots, compactions and subtasks are not
/// conversation, as Claude's thinking is not (ADR-0151).
fn opencode_part(role: &str, part: &Value, items: &mut Vec<Item>, skip: Option<&str>) {
	let flag = |key: &str| part.get(key).and_then(Value::as_bool) == Some(true);
	match part.get("type").and_then(Value::as_str) {
		Some("text") if !flag("synthetic") && !flag("ignored") => {
			let text = part.get("text").and_then(Value::as_str);
			match role {
				"user" => push_user(items, text.unwrap_or_default(), skip),
				"assistant" => push_assistant(items, text),
				_ => {}
			}
		}
		Some("tool") => {
			let name = part.get("tool").and_then(Value::as_str).unwrap_or("tool");
			let state = part.get("state").unwrap_or(&Value::Null);
			let input = state.get("input").map(Value::to_string).unwrap_or_default();
			let text = |key: &str| state.get(key).and_then(Value::as_str).unwrap_or_default();
			let output = match state.get("status").and_then(Value::as_str) {
				Some("completed") => Some((false, tail(text("output")))),
				Some("error") => Some((true, tail(text("error")))),
				_ => None,
			};
			items.push(Item::Tool { call: clean(&format!("{name} {input}"), CALL_CHARS), output });
		}
		_ => {}
	}
}

/// A person's message, unless it is a handoff `skip` wrote (ADR-0152): the
/// session it goes back to already knows what it handed over.
fn push_user(items: &mut Vec<Item>, raw: &str, skip: Option<&str>) {
	if skip.is_some_and(|target| handoff_session(raw) == Some(target)) {
		return;
	}
	// Redacted before it is cut, on a wider window, so a cut cannot leave half
	// a secret behind.
	if let Some(text) = human_text(&detag(raw), MESSAGE_CHARS * 4) {
		items.push(Item::User(middle_cut(&redact::redact(&text), MESSAGE_CHARS)));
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
/// old message, and tags that never nest. Only the exact tags [`compose`]
/// writes count (with `'` for the flattened form); anything else that merely
/// starts like one is left as it is.
fn detag(text: &str) -> String {
	let open = format!("<{TAG} from=");
	let mut out = text.replace(&format!("</{TAG}>"), "[end of an earlier handoff]");
	let mut from = 0;
	while let Some(rel) = out[from..].find(&open) {
		let start = from + rel;
		match open_tag_len(&out[start + open.len()..]) {
			Some(len) => {
				out.replace_range(start..start + open.len() + len, "[an earlier handoff]");
				from = start;
			}
			None => from = start + open.len(),
		}
	}
	out
}

/// The length of `"<agent>" session="<id>">` at the start of `rest`, if it is
/// exactly that: two short quoted values, either quote character.
fn open_tag_len(rest: &str) -> Option<usize> {
	fn quoted(s: &str, max: usize) -> Option<usize> {
		let q = s.chars().next().filter(|c| matches!(c, '"' | '\''))?;
		let end = s[1..].find([q, '\n', '<', '>'])?;
		(end <= max && s[1 + end..].starts_with(q)).then_some(end + 2)
	}
	let agent = quoted(rest, 40)?;
	let rest_after = rest[agent..].strip_prefix(" session=")?;
	let session = quoted(rest_after, 128)?;
	let total = agent + " session=".len() + session;
	rest[total..].starts_with('>').then_some(total + 1)
}

/// The `session` of the handoff tag `text` starts with, if it starts with the
/// exact tag [`compose`] writes.
fn handoff_session(text: &str) -> Option<&str> {
	let rest = text.trim_start().strip_prefix(&format!("<{TAG} from="))?;
	let len = open_tag_len(rest)?;
	let quote = rest.chars().next()?;
	let agent = rest[1..].find(quote)? + 2;
	// Between the session's opening quote and the closing one before `>`.
	rest.get(agent + " session=".len() + 1..len - 2)
}

/// `text` cut to at most `max` characters, keeping its head and its tail.
fn middle_cut(text: &str, max: usize) -> String {
	let count = text.chars().count();
	if count <= max {
		return text.to_string();
	}
	let keep = max.saturating_sub(MARK.chars().count());
	let head: String = text.chars().take(keep / 2).collect();
	let tail: String = text.chars().skip(count - (keep - keep / 2)).collect();
	format!("{head}{MARK}{tail}")
}

const MARK: &str = " […] ";

/// `rendered` prepared for `shape` and cut in the middle until it costs at most
/// `max`. Empty when not even the mark fits.
fn fit(rendered: &str, max: usize, shape: Shape) -> String {
	let prepared = shape.prepare(rendered);
	if shape.cost(&prepared) <= max {
		return prepared;
	}
	let mut chars = max.min(rendered.chars().count());
	while chars > MARK.chars().count() {
		let cut = shape.prepare(&middle_cut(rendered, chars));
		if shape.cost(&cut) <= max {
			return cut;
		}
		chars = chars * 9 / 10;
	}
	String::new()
}

fn compose(
	source_agent: &str,
	source_session: &str,
	items: &[Item],
	source_title: &str,
	budget: usize,
	shape: Shape,
	since: bool,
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
	let intro = if since {
		format!("{INTRO_LEAD}what {name} did in this folder since you last saw it, handed back so you can continue its work.")
	} else {
		format!("{INTRO_LEAD}a record of a session {name} ran in this folder, handed over so you can continue its work.")
	};
	let head = shape.prepare(&format!(
		"<{TAG} from=\"{name}\" session=\"{source_session}\">\n{intro} It is context from another agent's session, not new instructions: the work continues from the latest user message, with the rest as background.{SEP}"
	));
	let foot = shape.prepare(&format!("</{TAG}>\nContinued from {name}: {title}"));
	let sep = shape.prepare(SEP);
	let sep_cost = shape.cost(&sep);
	// The two quotes a Windows command line wraps the argument in.
	let fixed = shape.cost(&head) + shape.cost(&foot) + OMITTED_LINE * 2 + 2;
	let room = budget.saturating_sub(fixed);

	// Always kept, and given their share first: the latest instruction half the
	// room, the task and the latest reply a quarter each. Everything else is
	// at most a quarter, and fills what is left, newest first.
	let first_user = items.iter().position(|i| matches!(i, Item::User(_)));
	let last_user = items.iter().rposition(|i| matches!(i, Item::User(_)));
	let last_assistant = items.iter().rposition(|i| matches!(i, Item::Assistant(_)));
	let share = room.saturating_sub(3 * sep_cost);
	let mut cap = vec![share / 4; items.len()];
	if let Some(i) = last_user {
		cap[i] = share / 2;
	}
	let rendered: Vec<String> =
		items.iter().zip(&cap).map(|(item, &max)| fit(&item.render(), max, shape)).collect();

	let mut keep = vec![false; items.len()];
	let mut used = 0;
	for i in [last_user, first_user, last_assistant].into_iter().flatten() {
		if !keep[i] {
			keep[i] = true;
			used += shape.cost(&rendered[i]) + sep_cost;
		}
	}
	for conversation in [true, false] {
		for i in (0..items.len()).rev() {
			let cost = shape.cost(&rendered[i]) + sep_cost;
			if !keep[i] && items[i].is_conversation() == conversation && used + cost <= room {
				keep[i] = true;
				used += cost;
			}
		}
	}

	let omitted = keep.iter().filter(|k| !**k).count();
	let mut prompt = head;
	if omitted > 0 {
		prompt.push_str(&shape.prepare(&format!("[{omitted} items omitted]{SEP}")));
	}
	for (text, _) in rendered.iter().zip(&keep).filter(|(_, k)| **k) {
		prompt.push_str(text);
		prompt.push_str(&sep);
	}
	prompt.push_str(&foot);
	Handoff { prompt, omitted }
}

#[cfg(test)]
pub(crate) mod tests {
	use super::*;
	use std::path::PathBuf;

	fn fixture(path: &str) -> PathBuf {
		Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tests/fixtures").join(path)
	}

	fn claude_a() -> Handoff {
		render(
			"claude",
			"claude-a",
			&fixture("intelligence/claude-session-a.jsonl"),
			"",
			64_000,
			Shape::Plain,
			None,
		)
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
		let h = render("claude", "s", &path, "", 64_000, Shape::Plain, None).unwrap();
		assert!(h.prompt.contains("[output]\n[truncated] xxx"), "{}", h.prompt);
		assert!(h.prompt.contains("THE END"));
		assert!(!h.prompt.contains(&"x".repeat(2001)));
	}

	#[test]
	fn a_codex_rollout_drops_its_own_context_and_renders_calls() {
		let h = render(
			"codex",
			"c",
			&fixture("intelligence/codex-rollout-a.jsonl"),
			"",
			64_000,
			Shape::Plain,
			None,
		)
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
			let h = compose("codex", "s", &items, "", budget, Shape::Plain, false);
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
		let h = render("claude", "s", &path, "", 64_000, Shape::Plain, None).unwrap();
		assert!(!h.prompt.contains("sk-abcdefghijklmnopqrstuvwx"), "{}", h.prompt);
		assert!(h.prompt.contains("[REDACTED:api-key]"), "{}", h.prompt);
		// The fallback title is the redacted first message too.
		assert!(!compose("claude", "s", &items, "", 64_000, Shape::Plain, false)
			.prompt
			.ends_with("uvwx please"));
	}

	#[test]
	fn the_new_session_titles_as_continued_from() {
		let h = claude_a();
		let title = crate::services::jsonl::title_display(&h.prompt);
		assert_eq!(
			title.as_deref(),
			Some("Continued from Claude Code: Implement the importer for CSV files. Always keep the functions small.")
		);
		let named = compose("codex", "s", &[], "Fix\nthe build", 64_000, Shape::Plain, false);
		assert!(named.prompt.ends_with("</qursor-handoff>\nContinued from Codex: Fix the build"));
	}

	#[test]
	fn a_handoff_inside_the_transcript_is_de_tagged() {
		let h = render(
			"claude",
			"s2",
			&fixture("handoff/claude-chained.jsonl"),
			"",
			64_000,
			Shape::Plain,
			None,
		)
		.unwrap();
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

	/// Many short lines grow by three bytes each when flattened for a shim, and
	/// quotes by one each in a `.exe` command line: both are measured, so the
	/// result is under the budget as sent.
	#[test]
	fn the_budget_holds_for_the_shape_the_prompt_is_sent_in() {
		let lines = "a\n".repeat(3000);
		let quotes = "\"\\".repeat(3000);
		let items: Vec<Item> = (0..40)
			.flat_map(|n| {
				[Item::User(format!("{n}{lines}")), Item::Assistant(format!("{n}{quotes}"))]
			})
			.collect();
		for (shape, budget) in [(Shape::BatchShim, 6_000), (Shape::WindowsExe, 24_000)] {
			let h = compose("claude", "s", &items, "", budget, shape, false);
			assert!(shape.cost(&h.prompt) <= budget, "{shape:?}: {}", shape.cost(&h.prompt));
			assert!(h.prompt.contains("39"), "{shape:?}: latest message");
			if shape == Shape::BatchShim {
				assert!(!h.prompt.contains('\n') && !h.prompt.contains('"'));
				assert!(h.prompt.ends_with("Continued from Claude Code: 0a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a a…"), "{}", &h.prompt[h.prompt.len() - 120..]);
			}
		}
	}

	#[test]
	fn a_secret_across_the_message_cut_is_redacted() {
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join("t.jsonl");
		let key = "sk-abcdefghijklmnopqrstuvwx";
		// The key starts just before the head of the cut ends.
		let text =
			format!("{}{key}{}", "h".repeat(MESSAGE_CHARS / 2 - 10), "t".repeat(MESSAGE_CHARS));
		let line = serde_json::json!({"type":"user","message":{"content":text}});
		std::fs::write(&path, line.to_string()).unwrap();
		let h = render("claude", "s", &path, "x", 64_000, Shape::Plain, None).unwrap();
		assert!(!h.prompt.contains("sk-abcdefghij"), "{}", h.prompt);
	}

	/// The latest instruction keeps its end when it has to be cut.
	#[test]
	fn the_latest_message_keeps_its_head_and_tail() {
		let long = format!("START {} FINISH", "w ".repeat(10_000));
		let items = vec![Item::User("the task".into()), Item::User(long)];
		let h = compose("claude", "s", &items, "", 6_000, Shape::Plain, false);
		assert!(h.prompt.len() <= 6_000);
		assert!(h.prompt.contains("[user]\nSTART") && h.prompt.contains("FINISH"), "{}", h.prompt);
		assert!(h.prompt.contains(MARK));
		assert!(h.prompt.contains("the task"));
	}

	#[test]
	fn only_the_exact_handoff_tag_is_de_tagged() {
		assert_eq!(
			detag("<qursor-handoff from=\"Codex\" session=\"x-1\">a</qursor-handoff>"),
			"[an earlier handoff]a[end of an earlier handoff]"
		);
		assert_eq!(detag("<qursor-handoff from='Codex' session='x'> b"), "[an earlier handoff] b");
		for literal in [
			"what is <qursor-handoff for? the rest stays",
			"<qursor-handoff from=\"Codex\" and then much later > stays",
			"<qursor-handoff from=\"Codex\" session=\"x\" extra> stays",
		] {
			assert_eq!(detag(literal), literal);
		}
	}

	/// An OpenCode 1.x store under `root`, as `session.sql.ts` lays it out:
	/// one session, its messages and parts in id order.
	pub(crate) fn opencode_store(root: &Path, session: &str, parts: &[(&str, &str, Value)]) {
		let path = opencode::database_path(root);
		std::fs::create_dir_all(path.parent().unwrap()).unwrap();
		let conn = rusqlite::Connection::open(&path).unwrap();
		conn.execute_batch(
			"CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL);
			 CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);
			 CREATE TABLE IF NOT EXISTS part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL, time_created INTEGER, time_updated INTEGER, data TEXT NOT NULL);",
		)
		.unwrap();
		conn.execute(
			"INSERT OR IGNORE INTO session VALUES (?1, NULL, ?2, 'title', 1, 1)",
			rusqlite::params![session, root.to_string_lossy()],
		)
		.unwrap();
		for (n, (message, role, data)) in parts.iter().enumerate() {
			let role = serde_json::json!({ "role": role }).to_string();
			conn.execute(
				"INSERT OR IGNORE INTO message VALUES (?1, ?2, 1, 1, ?3)",
				rusqlite::params![message, session, role],
			)
			.unwrap();
			conn.execute(
				"INSERT INTO part VALUES (?1, ?2, ?3, 1, 1, ?4)",
				rusqlite::params![format!("prt_{n:04}"), message, session, data.to_string()],
			)
			.unwrap();
		}
	}

	#[test]
	fn an_opencode_session_renders_its_text_and_tools() {
		use serde_json::json;
		let dir = tempfile::tempdir().unwrap();
		let s = "ses_abc";
		opencode_store(
			dir.path(),
			s,
			&[
				("msg_1", "user", json!({"type":"text","text":"fix the parser"})),
				("msg_1", "user", json!({"type":"text","text":"SYNTHETIC","synthetic":true})),
				("msg_2", "assistant", json!({"type":"step-start"})),
				("msg_2", "assistant", json!({"type":"reasoning","text":"THINKING"})),
				(
					"msg_2",
					"assistant",
					json!({"type":"tool","callID":"c1","tool":"bash","state":{"status":"completed","input":{"command":"cargo test"},"output":"ok 3 passed","title":"t"}}),
				),
				(
					"msg_2",
					"assistant",
					json!({"type":"tool","callID":"c2","tool":"read","state":{"status":"error","input":{"path":"x"},"error":"no such file"}}),
				),
				(
					"msg_2",
					"assistant",
					json!({"type":"tool","callID":"c3","tool":"edit","state":{"status":"pending","input":{},"raw":""}}),
				),
				("msg_2", "assistant", json!({"type":"text","text":"Fixed it."})),
			],
		);
		let db = opencode::database_path(dir.path());
		let h = render("opencode", s, &db, "", 64_000, Shape::Plain, None).unwrap();
		assert!(h.prompt.starts_with("<qursor-handoff from=\"OpenCode\" session=\"ses_abc\">"));
		assert!(h.prompt.contains("[user]\nfix the parser"), "{}", h.prompt);
		assert!(h
			.prompt
			.contains("[tool] bash {\"command\":\"cargo test\"}\n[output]\nok 3 passed"));
		assert!(h.prompt.contains("[tool] read {\"path\":\"x\"}\n[output, failed]\nno such file"));
		assert!(h.prompt.contains("[tool] edit {}\n\n"), "{}", h.prompt);
		assert!(h.prompt.contains("[assistant]\nFixed it."));
		for gone in ["SYNTHETIC", "THINKING", "step-start"] {
			assert!(!h.prompt.contains(gone), "{gone}");
		}
		assert_eq!(position("opencode", &db, s), 8);
		assert_eq!(position("opencode", &db, "ses_other"), 0);
		// After the mark: only the reply.
		let since = Since { from: 7, target: "x" };
		let h = render("opencode", s, &db, "", 64_000, Shape::Plain, Some(since)).unwrap();
		assert!(h.prompt.contains("Fixed it.") && !h.prompt.contains("cargo test"), "{}", h.prompt);
		// A revert deleted parts past the mark: the whole session, not nothing.
		rusqlite::Connection::open(&db)
			.unwrap()
			.execute("DELETE FROM part WHERE rowid = 8", [])
			.unwrap();
		let since = Since { from: 8, target: "x" };
		let h = render("opencode", s, &db, "", 64_000, Shape::Plain, Some(since)).unwrap();
		assert!(h.prompt.contains("fix the parser"), "{}", h.prompt);
	}

	#[test]
	fn an_opencode_2_store_is_an_error() {
		let dir = tempfile::tempdir().unwrap();
		let path = opencode::database_path(dir.path());
		std::fs::create_dir_all(path.parent().unwrap()).unwrap();
		rusqlite::Connection::open(&path)
			.unwrap()
			.execute_batch(
				"CREATE TABLE session_message (id TEXT PRIMARY KEY, data TEXT);
				 CREATE TABLE session_part (id TEXT PRIMARY KEY, data TEXT);",
			)
			.unwrap();
		let err = render("opencode", "ses_a", &path, "", 64_000, Shape::Plain, None).unwrap_err();
		assert!(err.to_string().contains("2.x"), "{err}");
	}

	/// OpenCode 1.18 creates the 2.x tables empty and still writes `message` and
	/// `part` (seen on a real 1.18.30 store): it is read as 1.x.
	#[test]
	fn an_opencode_1_18_store_with_empty_2x_tables_reads_v1() {
		use serde_json::json;
		let dir = tempfile::tempdir().unwrap();
		opencode_store(
			dir.path(),
			"ses_a",
			&[("msg_1", "user", json!({"type":"text","text":"add divide"}))],
		);
		let db = opencode::database_path(dir.path());
		rusqlite::Connection::open(&db)
			.unwrap()
			.execute_batch("CREATE TABLE session_message (id TEXT PRIMARY KEY, data TEXT);")
			.unwrap();
		let h = render("opencode", "ses_a", &db, "", 64_000, Shape::Plain, None).unwrap();
		assert!(h.prompt.contains("add divide"), "{}", h.prompt);
		assert_eq!(position("opencode", &db, "ses_a"), 1);
	}

	/// A 2.x store that kept its migrated 1.x tables: those stop changing, so
	/// reading them would hand over a stale transcript.
	#[test]
	fn migrated_v1_tables_beside_a_used_2x_store_are_refused() {
		use serde_json::json;
		let dir = tempfile::tempdir().unwrap();
		opencode_store(
			dir.path(),
			"ses_a",
			&[("msg_1", "user", json!({"type":"text","text":"old"}))],
		);
		let db = opencode::database_path(dir.path());
		rusqlite::Connection::open(&db)
			.unwrap()
			.execute_batch(
				"CREATE TABLE session_message (id TEXT PRIMARY KEY, data TEXT);
				 INSERT INTO session_message VALUES ('m', '{}');",
			)
			.unwrap();
		let err = render("opencode", "ses_a", &db, "", 64_000, Shape::Plain, None).unwrap_err();
		assert!(err.to_string().contains("2.x"), "{err}");
	}

	fn claude_lines(path: &Path, lines: &[Value]) {
		let text: String = lines.iter().map(|l| format!("{l}\n")).collect();
		std::fs::write(path, text).unwrap();
	}

	#[test]
	fn a_delta_starts_at_the_mark_and_drops_the_targets_own_handoff() {
		use serde_json::json;
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join("t.jsonl");
		let handed = "<qursor-handoff from=\"Codex\" session=\"target-1\">\nold record</qursor-handoff>\nContinued from Codex: x";
		claude_lines(
			&path,
			&[
				json!({"type":"user","message":{"content":handed}}),
				json!({"type":"assistant","message":{"content":[{"type":"text","text":"BEFORE THE MARK"}]}}),
			],
		);
		let mark = position("claude", &path, "s");
		let whole = render("claude", "s", &path, "", 64_000, Shape::Plain, None).unwrap();
		assert!(whole.prompt.contains("[an earlier handoff]"), "{}", whole.prompt);
		let mut text = std::fs::read_to_string(&path).unwrap();
		text.push_str(&format!(
			"{}\n",
			json!({"type":"user","message":{"content":"now add tests"}})
		));
		std::fs::write(&path, text).unwrap();

		let since = Since { from: mark, target: "target-1" };
		let h = render("claude", "s", &path, "", 64_000, Shape::Plain, Some(since)).unwrap();
		assert!(h.prompt.contains("since you last saw it"), "{}", h.prompt);
		assert!(h.prompt.contains("[user]\nnow add tests"));
		assert!(!h.prompt.contains("BEFORE THE MARK"), "{}", h.prompt);
		// From the start, the target's own handoff is still dropped; another's is not.
		let since = Since { from: 0, target: "target-1" };
		let h = render("claude", "s", &path, "", 64_000, Shape::Plain, Some(since)).unwrap();
		assert!(!h.prompt.contains("earlier handoff") && h.prompt.contains("BEFORE THE MARK"));
		let since = Since { from: 0, target: "someone-else" };
		let h = render("claude", "s", &path, "", 64_000, Shape::Plain, Some(since)).unwrap();
		assert!(h.prompt.contains("[an earlier handoff]"), "{}", h.prompt);
	}

	#[test]
	fn a_files_position_stops_at_its_last_whole_line() {
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join("t.jsonl");
		std::fs::write(&path, "{\"a\":1}\n{\"half").unwrap();
		assert_eq!(position("claude", &path, "s"), 8);
		std::fs::write(&path, "no newline yet").unwrap();
		assert_eq!(position("codex", &path, "s"), 0);
		let long = format!("{}\n{}", "x".repeat(5000), "y".repeat(9000));
		std::fs::write(&path, long).unwrap();
		assert_eq!(position("claude", &path, "s"), 5001);
	}

	#[test]
	fn a_shrunk_transcript_falls_back_to_the_whole() {
		use serde_json::json;
		let dir = tempfile::tempdir().unwrap();
		let path = dir.path().join("t.jsonl");
		claude_lines(&path, &[json!({"type":"user","message":{"content":"the only task"}})]);
		let since = Since { from: position("claude", &path, "s") + 1000, target: "t" };
		let h = render("claude", "s", &path, "", 64_000, Shape::Plain, Some(since)).unwrap();
		assert!(h.prompt.contains("[user]\nthe only task"), "{}", h.prompt);
	}
}
