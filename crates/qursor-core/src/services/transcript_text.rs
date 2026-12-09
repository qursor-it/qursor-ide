//! Reading what an agent's transcript says, shared by everything that reads a
//! transcript for its meaning rather than for the index: the intelligence
//! extractor (F37) and the handoff renderer (F53, ADR-0150).
//!
//! **What counts as a person.** A Claude `user` record is often not one: it is
//! how a tool result is delivered, or an injected caveat, or a compaction
//! summary. Only text a human typed passes [`human_text`].

use serde_json::Value;

use crate::services::jsonl::{flatten_message_text, title_display};

/// The command a Codex tool call runs, from its JSON `arguments`.
pub fn codex_command(payload: &Value) -> Option<String> {
	let parsed: Value = match payload.get("arguments") {
		Some(Value::String(text)) => serde_json::from_str(text).ok()?,
		Some(object @ Value::Object(_)) => object.clone(),
		_ => return None,
	};
	command_from_value(parsed.get("command").or_else(|| parsed.get("cmd")))
}

/// `"cargo test"`, or `["bash", "-lc", "cargo test"]`, as one command line.
pub fn command_from_value(value: Option<&Value>) -> Option<String> {
	match value? {
		Value::String(text) => Some(text.clone()),
		Value::Array(parts) => {
			let parts: Vec<&str> = parts.iter().filter_map(Value::as_str).collect();
			match parts.as_slice() {
				[] => None,
				[_, flag, rest @ ..] if matches!(*flag, "-lc" | "-c") && !rest.is_empty() => {
					Some(rest.join(" "))
				}
				all => Some(all.join(" ")),
			}
		}
		_ => None,
	}
}

/// Whether a Codex tool call failed, and its text.
///
/// Where the exit code is not stated, the call is **not** called failed: absence
/// of evidence is not a failure any more than it is a success.
pub fn codex_result(payload: &Value) -> (bool, String) {
	match payload.get("output") {
		Some(Value::String(text)) => match serde_json::from_str::<Value>(text) {
			Ok(Value::Object(object)) => {
				let body = object.get("output").and_then(Value::as_str).unwrap_or_default();
				let code =
					object.get("metadata").and_then(|m| m.get("exit_code")).and_then(Value::as_i64);
				(code.is_some_and(|c| c != 0), body.to_string())
			}
			_ => (exit_code_in_text(text).is_some_and(|c| c != 0), text.clone()),
		},
		Some(Value::Object(object)) => {
			let failed = object.get("success").and_then(Value::as_bool) == Some(false);
			let text = object.get("content").and_then(Value::as_str).unwrap_or_default();
			(failed, text.to_string())
		}
		Some(other @ Value::Array(_)) => (false, flatten_message_text(other)),
		_ => (false, String::new()),
	}
}

/// `Exit code: 2`, `exited with code 1`.
pub fn exit_code_in_text(text: &str) -> Option<i64> {
	let lower: String = text.chars().take(400).collect::<String>().to_lowercase();
	for marker in ["exit code:", "exit code ", "exited with code "] {
		if let Some(at) = lower.find(marker) {
			let digits: String = lower[at + marker.len()..]
				.trim_start()
				.chars()
				.take_while(|c| c.is_ascii_digit() || *c == '-')
				.collect();
			if let Ok(code) = digits.parse() {
				return Some(code);
			}
		}
	}
	None
}

/// The text of a message a human typed, or `None` when the record only looks
/// like one: a slash command, a shell escape, a caveat, an interrupt marker, a
/// compaction summary, or text that is nothing but injected context.
pub fn human_text(raw: &str, max_chars: usize) -> Option<String> {
	let text = raw.trim();
	if text.is_empty() {
		return None;
	}
	const MACHINERY: [&str; 7] = [
		"<command-name>",
		"<command-message>",
		"<bash-input>",
		"<bash-stdout>",
		"<local-command-stdout>",
		"<local-command-stderr>",
		"<local-command-caveat>",
	];
	if MACHINERY.iter().any(|m| text.contains(m))
		|| text.starts_with("[Request interrupted by user")
		|| text.starts_with("This session is being continued from a previous conversation")
	{
		return None;
	}
	let stripped = title_display(text)?;
	let stripped = stripped.trim();
	// Whatever still opens with a tag we did not strip is a harness message.
	if let Some(rest) = stripped.strip_prefix('<') {
		let name: String =
			rest.chars().take_while(|c| c.is_ascii_lowercase() || matches!(c, '-' | '_')).collect();
		if name.len() >= 3 && rest[name.len()..].starts_with('>') {
			return None;
		}
	}
	Some(stripped.chars().take(max_chars).collect())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn human_text_rejects_what_only_looks_like_a_person() {
		assert!(human_text("<command-name>/clear</command-name>", 4000).is_none());
		assert!(human_text("<bash-input>git pull</bash-input>", 4000).is_none());
		assert!(human_text("[Request interrupted by user for tool use]", 4000).is_none());
		assert!(human_text("<system-reminder>be careful</system-reminder>", 4000).is_none());
		assert!(human_text("<task-notification>done</task-notification>", 4000).is_none());
		assert!(human_text("This session is being continued from a previous conversation", 4000)
			.is_none());
		assert_eq!(
			human_text("<system-reminder>x</system-reminder>No, use pnpm", 4000).as_deref(),
			Some("No, use pnpm")
		);
		assert_eq!(human_text("  plain words ", 4000).as_deref(), Some("plain words"));
	}
}
