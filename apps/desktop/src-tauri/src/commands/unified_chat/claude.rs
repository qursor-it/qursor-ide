//! F54, ADR-0166. A user's unmodified local CLI owns its authentication.
use super::{
	agent_cli, agents, profiles, settings, Answer, Attachment, Chunk, Db, KillOnDrop, Model, Rpc,
	Selection, Ticket,
};
use anyhow::{bail, ensure, Context, Result};
use serde::Deserialize;
use serde_json::{json, Value};
use std::ffi::OsString;
use std::io::Read;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};
use tauri::ipc::Channel;

const SAFE: &[&str] =
	&["--restricted", "--safe-mode", "--strict-mcp-config", "--disable-slash-commands"];
const TURN: &[&str] = &[
	"-p",
	"--verbose",
	"--input-format",
	"stream-json",
	"--output-format",
	"stream-json",
	"--include-partial-messages",
	"--no-session-persistence",
	"--tools=",
	"--disallowedTools=mcp__*",
	"--permission-mode",
	"dontAsk",
	"--permission-prompts",
	"none",
	"--max-turns",
	"1",
];

fn catalog() -> Vec<Model> {
	[("default", "Claude Code default"), ("sonnet", "Sonnet"), ("opus", "Opus"), ("haiku", "Haiku")]
		.into_iter()
		.map(|(id, name)| Model {
			id: id.into(),
			name: name.into(),
			efforts: if id == "haiku" {
				vec![]
			} else {
				vec!["low".into(), "medium".into(), "high".into()]
			},
		})
		.collect()
}

fn turn_args(selection: &Selection) -> Result<Vec<&str>> {
	let id = if selection.model.is_empty() { "default" } else { selection.model.as_str() };
	let model = catalog()
		.into_iter()
		.find(|m| m.id == id)
		.context("Choose a supported Claude Code model.")?;
	let mut args = TURN.to_vec();
	if id != "default" {
		args.extend(["--model", id]);
	}
	if !selection.effort.is_empty() {
		ensure!(
			model.efforts.contains(&selection.effort),
			"Choose a supported Claude Code effort."
		);
		args.extend(["--effort", selection.effort.as_str()]);
	} else if !model.efforts.is_empty() {
		args.extend(["--effort", "medium"]);
	}
	Ok(args)
}

fn command(bin: &Path, home: &Path, cwd: &str, args: &[&str]) -> Result<Command> {
	// Do not change auth methods or silently bill a non-interactive turn via API.
	for key in [
		"ANTHROPIC_API_KEY",
		"ANTHROPIC_AUTH_TOKEN",
		"ANTHROPIC_BASE_URL",
		"ANTHROPIC_PROFILE",
		"CLAUDE_CODE_OAUTH_TOKEN",
		"CLAUDE_CODE_OAUTH_TOKEN_FILE_DESCRIPTOR",
		"CLAUDE_CODE_USE_BEDROCK",
		"CLAUDE_CODE_USE_VERTEX",
		"CLAUDE_CODE_USE_FOUNDRY",
		"CLAUDE_CODE_USE_GATEWAY",
		"CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
	] {
		ensure!(
			std::env::var_os(key).is_none_or(|v| v.is_empty()),
			"Claude Code has an authentication override. Use the native terminal or start Locus with your Claude plan sign-in only."
		);
	}
	let args: Vec<_> = SAFE.iter().chain(args).map(OsString::from).collect();
	let (exe, args) = agent_cli::launch_command(bin, &args)?;
	let mut cmd = Command::new(exe);
	cmd.args(args)
		.current_dir(cwd)
		.stdin(Stdio::piped())
		.stdout(Stdio::piped())
		.stderr(Stdio::null());
	crate::services::child_env::changes_for_current_env().apply_to_command(&mut cmd);
	cmd.env("CLAUDE_CONFIG_DIR", home);
	#[cfg(windows)]
	{
		use std::os::windows::process::CommandExt;
		cmd.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
	}
	#[cfg(unix)]
	{
		use std::os::unix::process::CommandExt;
		cmd.process_group(0);
	}
	Ok(cmd)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Status {
	logged_in: bool,
	auth_method: String,
	api_provider: String,
	subscription_type: String,
	api_key_source: Option<String>,
}

fn has_plan(bytes: &[u8]) -> bool {
	serde_json::from_slice::<Status>(bytes).is_ok_and(|s| {
		s.logged_in
			&& s.auth_method == "claude.ai"
			&& s.api_provider == "firstParty"
			&& s.api_key_source.is_none()
			&& matches!(
				s.subscription_type.as_str(),
				"pro" | "max" | "team" | "enterprise" | "ultra"
			)
	})
}

fn preflight(mut cmd: Command, ticket: &Ticket) -> Result<()> {
	let output = {
		let mut slots = ticket.processes.0.lock();
		let slot = slots.get_mut(&ticket.id).context("Chat cancelled.")?;
		ensure!(!slot.cancelled, "Chat cancelled.");
		let mut guard = KillOnDrop::new(
			cmd.stdin(Stdio::null()).spawn().context("Could not start Claude Code.")?,
		);
		let pipe = guard.child.stdout.take().context("Claude Code status unavailable.")?;
		slot.child = Some(guard);
		pipe
	};
	let (tx, rx) = mpsc::sync_channel(1);
	std::thread::Builder::new().name("claude-plan".into()).spawn(move || {
		let mut buf = Vec::new();
		let valid = output.take(65537).read_to_end(&mut buf).is_ok()
			&& buf.len() <= 65536
			&& has_plan(&buf);
		let _ = tx.send(valid);
	})?;
	let deadline = Instant::now() + Duration::from_secs(15);
	let ok = rx.recv_timeout(Duration::from_secs(15)).context("Claude Code status timed out.")?;
	while Instant::now() < deadline {
		let status = {
			let mut slots = ticket.processes.0.lock();
			let slot = slots.get_mut(&ticket.id).context("Chat cancelled.")?;
			slot.child.as_mut().context("Chat cancelled.")?.child.try_wait()?
		};
		if let Some(status) = status {
			ensure!(
				ok && status.success(),
				"Sign in to your Claude plan using Claude Code in the terminal. Check claude auth status and update the CLI if necessary."
			);
			let child = ticket.processes.0.lock().get_mut(&ticket.id).and_then(|s| s.child.take());
			ensure!(child.is_some(), "Chat cancelled.");
			drop(child);
			return Ok(());
		}
		std::thread::sleep(Duration::from_millis(10));
	}
	bail!("Claude Code status timed out.")
}

fn request(text: &str, images: &[Attachment]) -> Value {
	let mut content = vec![json!({"type":"text","text":text})];
	for image in images {
		content.push(json!({"type":"image","source":{"type":"base64","media_type":image.mime_type,"data":image.data}}));
	}
	json!({"type":"user","message":{"role":"user","content":content},"parent_tool_use_id":null,"session_id":""})
}

fn delta(v: &Value) -> Option<&str> {
	let event = &v["event"];
	(v["type"] == "stream_event"
		&& event["type"] == "content_block_delta"
		&& event["delta"]["type"] == "text_delta")
		.then(|| event["delta"]["text"].as_str())
		.flatten()
}

fn tokens(v: &Value) -> Option<(u64, Option<u64>)> {
	let usage = &v["usage"];
	let used =
		["input_tokens", "cache_creation_input_tokens", "cache_read_input_tokens", "output_tokens"]
			.iter()
			.filter_map(|k| usage[*k].as_u64())
			.fold(0u64, u64::saturating_add);
	let limit = v["modelUsage"]
		.as_object()
		.and_then(|models| models.values().next())
		.and_then(|m| m["contextWindow"].as_u64());
	(used > 0).then_some((used, limit))
}

pub(super) fn run(
	db: &Db,
	project: &str,
	cwd: &str,
	ticket: &Ticket,
	selection: &Selection,
	input: (Option<&str>, &[Attachment]),
	stream: Option<Channel<Chunk>>,
) -> Result<(Vec<Model>, Answer)> {
	let desc = agents::descriptor(agents::CLAUDE).context("Claude Code unavailable.")?;
	let bin = agent_cli::find_agent_binary(
		desc,
		settings::binary_override(db, agents::CLAUDE).as_deref(),
	)
	.context("Install Claude Code and sign in first.")?;
	let home = profiles::config_dir_for_spawn(db, agents::CLAUDE, project, None)
		.filter(|p| p.is_absolute())
		.context("Choose a local Claude Code profile.")?;
	let args = turn_args(selection)?;
	preflight(command(&bin, &home, cwd, &["auth", "status", "--json"])?, ticket)?;
	let (Some(text), images) = input else { return Ok((catalog(), Answer::default())) };
	let mut rpc = Rpc::start(command(&bin, &home, cwd, &args)?, ticket, stream)?;
	rpc.write(request(text, images))?;
	loop {
		let event = rpc.next()?;
		if let Some(text) = delta(&event) {
			rpc.emit("text", text)?;
		}
		if event["type"] == "result" {
			if event["subtype"] != "success" || event["is_error"] != false {
				bail!("Claude Code could not complete this turn. Check the CLI version, model and plan limits.");
			}
			if rpc.answer.text.is_empty() {
				if let Some(text) = event["result"].as_str() {
					rpc.emit("text", text)?;
				}
			}
			ensure!(!rpc.answer.text.trim().is_empty(), "Claude Code returned no text.");
			if let Some((used, limit)) = tokens(&event) {
				rpc.usage(used, limit)?;
			}
			return Ok((vec![], rpc.answer));
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	#[ignore = "checks the installed Claude Code account without starting a turn"]
	fn installed_plan_preflight() {
		let desc = agents::descriptor(agents::CLAUDE).expect("Claude descriptor");
		let bin = agent_cli::find_agent_binary(desc, None).expect("installed Claude Code");
		let home = dirs::home_dir().expect("home").join(".claude");
		let cwd = tempfile::tempdir().expect("project");
		let cmd =
			command(&bin, &home, &cwd.path().to_string_lossy(), &["auth", "status", "--json"])
				.expect("native Claude CLI");
		let ticket = super::super::Processes::default()
			.reserve(uuid::Uuid::new_v4().to_string())
			.expect("ticket");
		preflight(cmd, &ticket).expect("Claude subscription");
	}

	#[test]
	fn image_bytes_stay_in_the_stdin_message() {
		let image = Attachment {
			name: "private.png".into(),
			mime_type: "image/png".into(),
			data: "YXNk".into(),
		};
		let payload = request("describe", &[image]);
		let parts = &payload["message"]["content"];
		assert_eq!(parts[0]["text"], "describe");
		assert_eq!(
			parts[1]["source"],
			json!({"type":"base64","media_type":"image/png","data":"YXNk"})
		);
		assert!(!payload.to_string().contains("private.png"));
	}

	#[test]
	fn requires_native_subscription() {
		let mut v = json!({"loggedIn":true,"authMethod":"claude.ai","apiProvider":"firstParty","subscriptionType":"max"});
		assert!(has_plan(v.to_string().as_bytes()));
		for (key, bad) in [
			("loggedIn", json!(false)),
			("authMethod", json!("apiKey")),
			("apiProvider", json!("vertex")),
			("subscriptionType", json!(null)),
			("apiKeySource", json!("env")),
		] {
			let before = v[key].take();
			v[key] = bad;
			assert!(!has_plan(v.to_string().as_bytes()));
			v[key] = before;
		}
		assert!(!has_plan(b"not json"));
	}

	#[test]
	fn read_only_and_effort_cap_are_enforced() {
		let mut s = Selection {
			provider: super::super::Provider::Claude,
			model: "sonnet".into(),
			effort: "high".into(),
		};
		let args = turn_args(&s).expect("allowed alias");
		assert!(args.contains(&"--tools=") && args.contains(&"--disallowedTools=mcp__*"));
		assert!(args.contains(&"--no-session-persistence"));
		s.effort = "xhigh".into();
		assert!(turn_args(&s).is_err());
		s.effort.clear();
		s.model = "--dangerously-skip-permissions".into();
		assert!(turn_args(&s).is_err());
	}

	#[test]
	fn only_text_deltas_and_final_usage_cross_the_bridge() {
		let mut event = json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}});
		assert_eq!(delta(&event), Some("ok"));
		event["event"]["delta"]["type"] = json!("thinking_delta");
		assert_eq!(delta(&event), None);
		let result = json!({"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":9},"modelUsage":{"sonnet":{"contextWindow":200000}}});
		assert_eq!(tokens(&result), Some((24, Some(200000))));
	}
}
