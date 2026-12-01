//! When an idle Claude Code session may be suspended: the hook payloads reduced
//! to a [`HookState`], and the rule over it (docs/superpowers/specs/2026-12-01-session-suspend-design.md).

use serde_json::{json, Map, Value};

use crate::services::terminal::TerminalStatus;

/// One hook payload, reduced to what the suspend rule reads.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HookEvent {
	Stop { busy: bool },
	UserPromptSubmit,
	RequestOpened,
	RequestClosed,
	Other,
}

/// The event and the payload's `session_id`; `None` when the body is not JSON
/// or names no `hook_event_name`.
pub fn parse_hook(body: &str) -> Option<(HookEvent, Option<String>)> {
	let v: Value = serde_json::from_str(body).ok()?;
	let name = v.get("hook_event_name")?.as_str()?;
	let tool = v.get("tool_name").and_then(Value::as_str);
	// A list we cannot read counts as work in flight: never kill on a schema we don't know.
	let non_empty = |key: &str| match v.get(key) {
		None => false,
		Some(list) => list.as_array().is_none_or(|a| !a.is_empty()),
	};
	let session_id = v.get("session_id").and_then(Value::as_str).map(String::from);
	let event = match name {
		"Stop" => {
			HookEvent::Stop { busy: non_empty("background_tasks") || non_empty("session_crons") }
		}
		"UserPromptSubmit" => HookEvent::UserPromptSubmit,
		"PermissionRequest" | "Elicitation" => HookEvent::RequestOpened,
		"PreToolUse" if tool == Some("AskUserQuestion") => HookEvent::RequestOpened,
		"Notification"
			if matches!(
				v.get("notification_type").and_then(Value::as_str),
				Some("permission_prompt" | "elicitation_dialog")
			) =>
		{
			HookEvent::RequestOpened
		}
		"PostToolUse" if tool == Some("AskUserQuestion") => HookEvent::RequestClosed,
		"ElicitationResult" => HookEvent::RequestClosed,
		_ => HookEvent::Other,
	};
	Some((event, session_id))
}

/// What a session's hooks have said so far.
#[derive(Debug, Default, Clone, Copy)]
pub struct HookState {
	pub seen: bool,
	pub turn_finished: bool,
	pub open_request: bool,
	pub busy: bool,
	/// A hook named another session id: `/clear` moved the CLI to a new
	/// session, and a resume would bring back the one before it.
	pub session_moved: bool,
}

impl HookState {
	pub fn apply(&mut self, e: HookEvent) {
		self.seen = true;
		match e {
			HookEvent::Stop { busy } => {
				self.turn_finished = true;
				self.open_request = false;
				self.busy = busy;
			}
			HookEvent::UserPromptSubmit => {
				self.turn_finished = false;
				self.open_request = false;
			}
			HookEvent::RequestOpened => self.open_request = true,
			HookEvent::RequestClosed => self.open_request = false,
			HookEvent::Other => {}
		}
	}

	/// The title says the agent is working again: whatever a hook said is stale.
	pub fn on_working(&mut self) {
		self.turn_finished = false;
		self.open_request = false;
	}
}

/// A session the sweep is considering.
pub struct Candidate {
	pub claude_agent: bool,
	pub status: TerminalStatus,
	pub hooks: HookState,
	pub idle_ms: i64,
	pub on_screen: bool,
	pub in_delegation: bool,
	pub killed: bool,
}

pub fn should_suspend(c: &Candidate, minutes: i64) -> bool {
	minutes > 0
		&& c.claude_agent
		&& c.status == TerminalStatus::WaitingInput
		&& c.hooks.seen
		&& c.hooks.turn_finished
		&& !c.hooks.open_request
		&& !c.hooks.busy
		&& !c.hooks.session_moved
		&& c.idle_ms >= minutes.saturating_mul(60_000)
		&& !c.on_screen
		&& !c.in_delegation
		&& !c.killed
}

/// The `hooks` object of a session's `--settings`: every event the suspend rule
/// reads, posted to the session's own tools server. `AskUserQuestion` is matched
/// on the tool events because that is the only tool whose call is a request
/// waiting for the human.
pub fn hooks_settings(port: u16, token: &str) -> Map<String, Value> {
	let entry = json!([{
		"type": "http",
		"url": format!("http://127.0.0.1:{port}/hooks"),
		"headers": { "Authorization": format!("Bearer {token}") },
		"timeout": 5,
	}]);
	let plain = json!([{ "hooks": entry }]);
	let ask = json!([{ "matcher": "AskUserQuestion", "hooks": entry }]);
	let mut settings = Map::new();
	settings.insert(
		"hooks".into(),
		json!({
			"Stop": plain,
			"UserPromptSubmit": plain,
			"PermissionRequest": plain,
			"Elicitation": plain,
			"ElicitationResult": plain,
			"Notification": plain,
			"PreToolUse": ask,
			"PostToolUse": ask,
		}),
	);
	settings
}

#[cfg(test)]
mod tests {
	use super::*;

	fn event(body: &str) -> Option<HookEvent> {
		parse_hook(body).map(|(e, _)| e)
	}

	#[test]
	fn the_payload_session_id_comes_back_with_the_event() {
		let body = r#"{"hook_event_name":"Stop","session_id":"s-1"}"#;
		assert_eq!(parse_hook(body), Some((HookEvent::Stop { busy: false }, Some("s-1".into()))));
		assert_eq!(parse_hook(&stop("")), Some((HookEvent::Stop { busy: false }, None)));
	}

	#[test]
	fn hooks_settings_lists_every_observed_event() {
		let v = hooks_settings(4321, "tok");
		let hooks = v["hooks"].as_object().unwrap();
		let mut names: Vec<_> = hooks.keys().map(String::as_str).collect();
		names.sort_unstable();
		assert_eq!(
			names,
			[
				"Elicitation",
				"ElicitationResult",
				"Notification",
				"PermissionRequest",
				"PostToolUse",
				"PreToolUse",
				"Stop",
				"UserPromptSubmit"
			]
		);
		let stop = &hooks["Stop"][0];
		assert!(stop.get("matcher").is_none());
		let h = &stop["hooks"][0];
		assert_eq!(h["type"], "http");
		assert_eq!(h["url"], "http://127.0.0.1:4321/hooks");
		assert_eq!(h["headers"]["Authorization"], "Bearer tok");
		assert_eq!(h["timeout"], 5);
		for tool in ["PreToolUse", "PostToolUse"] {
			assert_eq!(hooks[tool][0]["matcher"], "AskUserQuestion");
			assert_eq!(hooks[tool][0]["hooks"][0], *h);
		}
	}

	fn stop(extra: &str) -> String {
		format!(r#"{{"hook_event_name":"Stop"{extra}}}"#)
	}

	#[test]
	fn stop_without_background_work_is_not_busy() {
		let body = stop(r#","background_tasks":[],"session_crons":[]"#);
		assert_eq!(event(&body), Some(HookEvent::Stop { busy: false }));
		assert_eq!(event(&stop("")), Some(HookEvent::Stop { busy: false }));
	}

	#[test]
	fn stop_with_a_background_task_is_busy() {
		let body = stop(r#","background_tasks":[{"id":"b1"}]"#);
		assert_eq!(event(&body), Some(HookEvent::Stop { busy: true }));
	}

	#[test]
	fn stop_with_a_session_cron_is_busy() {
		let body = stop(r#","background_tasks":[],"session_crons":[{"id":"c1"}]"#);
		assert_eq!(event(&body), Some(HookEvent::Stop { busy: true }));
	}

	#[test]
	fn pre_tool_use_opens_a_request_only_for_ask_user_question() {
		let pre =
			|tool: &str| format!(r#"{{"hook_event_name":"PreToolUse","tool_name":"{tool}"}}"#);
		assert_eq!(event(&pre("Bash")), Some(HookEvent::Other));
		assert_eq!(event(&pre("AskUserQuestion")), Some(HookEvent::RequestOpened));
	}

	#[test]
	fn permission_request_opens_whatever_the_tool() {
		let body = r#"{"hook_event_name":"PermissionRequest","tool_name":"AskUserQuestion"}"#;
		assert_eq!(event(body), Some(HookEvent::RequestOpened));
	}

	#[test]
	fn notification_opens_a_request_only_for_prompts() {
		let n =
			|t: &str| format!(r#"{{"hook_event_name":"Notification","notification_type":"{t}"}}"#);
		assert_eq!(event(&n("permission_prompt")), Some(HookEvent::RequestOpened));
		assert_eq!(event(&n("elicitation_dialog")), Some(HookEvent::RequestOpened));
		assert_eq!(event(&n("idle_prompt")), Some(HookEvent::Other));
	}

	#[test]
	fn requests_close_on_their_answer() {
		let post = r#"{"hook_event_name":"PostToolUse","tool_name":"AskUserQuestion"}"#;
		let bash = r#"{"hook_event_name":"PostToolUse","tool_name":"Bash"}"#;
		let result = r#"{"hook_event_name":"ElicitationResult"}"#;
		assert_eq!(event(post), Some(HookEvent::RequestClosed));
		assert_eq!(event(bash), Some(HookEvent::Other));
		assert_eq!(event(result), Some(HookEvent::RequestClosed));
	}

	#[test]
	fn invalid_json_or_a_missing_event_name_is_none() {
		assert_eq!(event("{"), None);
		assert_eq!(event(r#"{"tool_name":"Bash"}"#), None);
	}

	#[test]
	fn stop_closes_an_open_request() {
		let mut s = HookState::default();
		s.apply(HookEvent::RequestOpened);
		assert!(s.open_request);
		s.apply(HookEvent::Stop { busy: true });
		assert!(s.seen && s.turn_finished && !s.open_request && s.busy);
	}

	#[test]
	fn working_title_resets_turn_and_requests() {
		let mut s = HookState::default();
		s.apply(HookEvent::Stop { busy: false });
		s.apply(HookEvent::RequestOpened);
		s.on_working();
		assert!(s.seen && !s.turn_finished && !s.open_request);
	}

	#[test]
	fn prompt_reopens_the_turn() {
		let mut s = HookState::default();
		s.apply(HookEvent::Stop { busy: false });
		s.apply(HookEvent::UserPromptSubmit);
		assert!(!s.turn_finished && !s.open_request);
	}

	#[test]
	fn other_only_marks_the_session_seen() {
		let mut s = HookState::default();
		s.apply(HookEvent::Other);
		assert!(s.seen && !s.turn_finished && !s.open_request && !s.busy);
	}

	const MIN: i64 = 15;

	fn candidate() -> Candidate {
		Candidate {
			claude_agent: true,
			status: TerminalStatus::WaitingInput,
			hooks: HookState { seen: true, turn_finished: true, ..Default::default() },
			idle_ms: MIN * 60_000,
			on_screen: false,
			in_delegation: false,
			killed: false,
		}
	}

	#[test]
	fn an_idle_finished_session_is_suspended() {
		assert!(should_suspend(&candidate(), MIN));
	}

	fn blocked_by(name: &str, f: impl FnOnce(&mut Candidate)) {
		let mut c = candidate();
		f(&mut c);
		assert!(!should_suspend(&c, MIN), "{name}");
	}

	#[test]
	fn each_blocker_keeps_the_session_alive() {
		blocked_by("not claude", |c| c.claude_agent = false);
		blocked_by("not waiting", |c| c.status = TerminalStatus::Working);
		blocked_by("no hook seen", |c| c.hooks.seen = false);
		blocked_by("turn not finished", |c| c.hooks.turn_finished = false);
		blocked_by("open request", |c| c.hooks.open_request = true);
		blocked_by("busy", |c| c.hooks.busy = true);
		blocked_by("session moved", |c| c.hooks.session_moved = true);
		blocked_by("one ms short", |c| c.idle_ms = MIN * 60_000 - 1);
		blocked_by("on screen", |c| c.on_screen = true);
		blocked_by("in delegation", |c| c.in_delegation = true);
		blocked_by("killed", |c| c.killed = true);
	}

	#[test]
	fn a_task_list_that_is_not_an_array_counts_as_busy() {
		let body = stop(r#","background_tasks":"running""#);
		assert_eq!(event(&body), Some(HookEvent::Stop { busy: true }));
		let body = stop(r#","session_crons":null"#);
		assert_eq!(event(&body), Some(HookEvent::Stop { busy: true }));
	}

	#[test]
	fn a_huge_setting_does_not_overflow() {
		assert!(!should_suspend(&candidate(), i64::MAX));
	}

	#[test]
	fn zero_minutes_disables_suspension() {
		assert!(!should_suspend(&candidate(), 0));
	}

	#[test]
	fn an_open_permission_blocks_forever() {
		let mut c = candidate();
		c.hooks.open_request = true;
		c.idle_ms = i64::MAX;
		assert!(!should_suspend(&c, MIN));
	}
}
