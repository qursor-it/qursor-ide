//! One-shot decisions tied to the live turn (ADR-0168).
use super::{redact, AppError, AppResult, Processes};
use anyhow::{ensure, Context};
use serde::Serialize;
use serde_json::{json, Value};
use std::sync::mpsc::{self, Receiver, SyncSender};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
	request_id: String,
	approval_id: String,
	title: String,
	detail: String,
}

pub(super) struct Pending {
	id: String,
	tx: SyncSender<bool>,
}

impl Processes {
	pub(super) fn register(
		&self,
		request: &str,
		title: &str,
		detail: &str,
	) -> anyhow::Result<(Approval, Receiver<bool>)> {
		let mut slots = self.0.lock();
		let slot = slots.get_mut(request).context("Chat cancelled.")?;
		ensure!(!slot.cancelled && slot.pending.is_none(), "Chat approval unavailable.");
		let id = uuid::Uuid::new_v4().to_string();
		let (tx, rx) = mpsc::sync_channel(1);
		slot.pending = Some(Pending { id: id.clone(), tx });
		Ok((
			Approval {
				request_id: request.into(),
				approval_id: id,
				title: title.into(),
				detail: detail.into(),
			},
			rx,
		))
	}

	pub(super) fn resolve(&self, request: &str, id: &str, allow: bool) -> AppResult<()> {
		let stale = || AppError::Conflict("This approval is no longer pending.".into());
		let mut slots = self.0.lock();
		let slot = slots.get_mut(request).ok_or_else(stale)?;
		if slot.cancelled || slot.pending.as_ref().is_none_or(|p| p.id != id) {
			return Err(stale());
		}
		let pending = slot.pending.take().ok_or_else(stale)?;
		pending.tx.try_send(allow).map_err(|_| stale())
	}
}

/// Never ask the user to approve an operation we cannot display in full.
pub(super) fn displayable(text: &str) -> bool {
	let unsafe_control = |c: char| {
		(c.is_control() && !matches!(c, '\n' | '\t'))
			|| matches!(c,'\u{061c}'|'\u{200b}'..='\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{feff}')
	};
	!text.trim().is_empty()
		&& text.len() <= 16_384
		&& !text.chars().any(unsafe_control)
		&& redact(text) == text
}

pub(super) struct Proposal {
	pub title: &'static str,
	pub detail: String,
	pub grant: Value,
}

pub(super) fn proposal(
	method: &str,
	p: &Value,
	acp: Option<&str>,
	codex: Option<&(String, String)>,
) -> Option<Proposal> {
	match method {
		"session/request_permission" if p["sessionId"].as_str()? == acp? => {
			let options = p["options"].as_array()?;
			let mut once = options.iter().filter(|o| o["kind"] == "allow_once");
			let id = once.next()?["optionId"].as_str()?;
			if once.next().is_some() {
				return None;
			}
			if id.is_empty() || options.iter().filter(|o| o["optionId"] == id).count() != 1 {
				return None;
			}
			let call = &p["toolCall"];
			let label = call["title"].as_str()?.trim();
			if label.is_empty() || call["toolCallId"].as_str()?.is_empty() {
				return None;
			}
			let mut details = json!({"action":label});
			for field in ["kind", "locations", "rawInput"] {
				if !call[field].is_null() {
					details[field] = call[field].clone();
				}
			}
			let detail = serde_json::to_string_pretty(&details).ok()?;
			Some(Proposal {
				title: "Allow this agent action once?",
				detail,
				grant: json!({"result":{"outcome":{"outcome":"selected","optionId":id}}}),
			})
		}
		"item/commandExecution/requestApproval" => {
			let (thread, turn) = codex?;
			if p["threadId"] != thread.as_str()
				|| p["turnId"] != turn.as_str()
				|| p["itemId"].as_str()?.is_empty()
				|| p.get("kind").is_some_and(|kind| kind != "command")
				|| !p["networkApprovalContext"].is_null()
				|| (!p["availableDecisions"].is_null()
					&& !p["availableDecisions"].as_array()?.iter().any(|v| v == "accept"))
			{
				return None;
			}
			let command = p["command"].as_str()?;
			let cwd = p["cwd"].as_str()?;
			if command.trim().is_empty() || cwd.trim().is_empty() {
				return None;
			}
			Some(Proposal {
				title: "Allow Codex to run outside the sandbox once?",
				detail: format!("Working directory\n{cwd}\n\nCommand\n{command}"),
				grant: json!({"result":{"decision":"accept"}}),
			})
		}
		_ => None,
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	#[test]
	fn approvals_are_request_scoped_and_consumed_once() {
		let pool = Processes::default();
		let id = uuid::Uuid::new_v4().to_string();
		let _ticket = pool.reserve(id.clone()).expect("reserve turn");
		let (a, rx) = pool.register(&id, "title", "detail").expect("first approval");
		assert!(pool.register(&id, "other", "detail").is_err());
		assert!(pool.resolve("other", &a.approval_id, true).is_err());
		assert!(pool.resolve(&id, "stale", true).is_err());
		pool.resolve(&id, &a.approval_id, false).expect("deny once");
		assert!(!rx.recv().expect("denial delivered"));
		let (b, rx) = pool.register(&id, "title", "detail").expect("second approval");
		assert!(pool.resolve(&id, &a.approval_id, true).is_err());
		pool.resolve(&id, &b.approval_id, true).expect("allow once");
		assert!(rx.recv().expect("approval delivered"));
		let (c, rx) = pool.register(&id, "title", "detail").expect("pending approval");
		pool.stop(&id);
		assert!(rx.recv().is_err());
		assert!(pool.resolve(&id, &c.approval_id, true).is_err());
		assert!(pool.register(&id, "title", "detail").is_err());
	}
	#[test]
	fn acp_never_grants_a_persistent_or_ambiguous_choice() {
		let mut params = json!({"sessionId":"a","toolCall":{"title":"List files","toolCallId":"1"},"options":[{"optionId":"always","kind":"allow_always"}]});
		let choose = |p: &Value, session| proposal("session/request_permission", p, session, None);
		assert!(choose(&params, Some("a")).is_none());
		params["options"]
			.as_array_mut()
			.expect("option list")
			.push(json!({"optionId":"always","kind":"allow_once"}));
		assert!(choose(&params, Some("a")).is_none());
		params["options"][1]["optionId"] = json!("once");
		assert!(choose(&params, Some("b")).is_none());
		assert!(choose(&params, None).is_none());
		let decision = choose(&params, Some("a")).expect("one-time choice");
		assert_eq!(decision.grant["result"]["outcome"]["optionId"], "once");
	}
	#[test]
	fn codex_approves_only_explicit_commands_in_the_active_turn() {
		let mut p =
			json!({"threadId":"t","turnId":"a","itemId":"x","command":"git status","cwd":"/repo"});
		let scope = ("t".to_owned(), "a".to_owned());
		let choose =
			|p: &Value| proposal("item/commandExecution/requestApproval", p, None, Some(&scope));
		assert_eq!(choose(&p).expect("scoped approval").grant["result"]["decision"], "accept");
		p["turnId"] = json!("other");
		assert!(choose(&p).is_none());
		p["turnId"] = json!("a");
		p["kind"] = json!("stdin");
		assert!(choose(&p).is_none());
		p["kind"] = json!("command");
		p["networkApprovalContext"] = json!({"host":"example"});
		assert!(choose(&p).is_none());
		assert!(!displayable("text\u{202e}exe"));
		assert!(!displayable("password=secret"));
		assert!(!displayable(&"x".repeat(17_000)));
	}
}
