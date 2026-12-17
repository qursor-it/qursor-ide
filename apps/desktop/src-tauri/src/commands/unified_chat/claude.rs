//! F54, ADR-0166. A user's unmodified local CLI owns its authentication.
use super::{
	agent_cli, agents, profiles, settings, Answer, Attachment, Chunk, Db, KillOnDrop, Mode, Model,
	Prompt, Rpc, Selection, Ticket, Usage,
};
use crate::models::{UsageReading, UsageSource, UsageWindow};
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
	"--disallowedTools=mcp__*",
];
const ASK: &[&str] = &[
	"--tools=",
	"--permission-mode",
	"dontAsk",
	"--permission-prompts",
	"none",
	"--max-turns",
	"1",
];
// ADR-0168. Ask rules precede allow rules. The CLI must consult the host for
// each candidate, including reads it would ordinarily perform silently.
const EDIT: &[&str] = &[
	"--tools=Read,Edit",
	"--permission-mode",
	"default",
	"--permission-prompts",
	"host",
	"--permission-prompt-tool",
	"stdio",
	"--settings",
	r#"{"permissions":{"ask":["Read","Edit"]}}"#,
	"--max-turns",
	"12",
];

fn valid_model(id: &str) -> bool {
	id.len() <= 100
		&& id.starts_with(|c: char| c.is_ascii_alphanumeric())
		&& id.bytes().all(|c| c.is_ascii_alphanumeric() || b"-_.[]".contains(&c))
}

fn catalog(event: &Value) -> Result<Vec<Model>> {
	let entries = event["response"]["response"]["models"]
		.as_array()
		.context("Update Claude Code to load its model catalog.")?;
	let models = entries
		.iter()
		.filter_map(|m| {
			let id = m["value"].as_str().filter(|v| valid_model(v))?;
			let name = m["displayName"].as_str().unwrap_or(id);
			let name = if id == "default" {
				format!("Default · {}", m["resolvedModel"].as_str().unwrap_or(name))
			} else {
				name.to_owned()
			};
			let efforts = m["supportedEffortLevels"]
				.as_array()
				.into_iter()
				.flatten()
				.filter_map(Value::as_str)
				.filter(|v| matches!(*v, "low" | "medium" | "high"))
				.map(str::to_owned)
				.collect();
			Some(Model { id: id.into(), name, efforts })
		})
		.collect::<Vec<_>>();
	ensure!(!models.is_empty(), "Claude Code returned no selectable models.");
	Ok(models)
}

// ADR-0172 requires an exact session. --resume also accepts names and search terms.
fn valid_session_id(id: &str) -> bool {
	id.len() == 36 && uuid::Uuid::parse_str(id).is_ok()
}

fn turn_args<'a>(
	selection: &'a Selection,
	mode: Mode,
	prompt: Option<&'a Prompt>,
) -> Result<Vec<&'a str>> {
	let id = if selection.model.is_empty() { "default" } else { selection.model.as_str() };
	ensure!(valid_model(id), "Choose a supported Claude Code model.");
	let mut args = TURN.to_vec();
	if let Some(prompt) = prompt.filter(|p| p.native) {
		if let Some(session) = prompt.resume.as_deref() {
			ensure!(valid_session_id(session), "Invalid Claude Code session ID.");
			args.extend(["--resume", session]);
		}
	} else {
		args.push("--no-session-persistence");
	}
	args.extend_from_slice(if mode == Mode::Auto { EDIT } else { ASK });
	if id != "default" {
		args.extend(["--model", id]);
	}
	if !selection.effort.is_empty() {
		ensure!(
			matches!(selection.effort.as_str(), "low" | "medium" | "high"),
			"Choose a supported Claude Code effort."
		);
		args.extend(["--effort", selection.effort.as_str()]);
	} else if matches!(id, "default" | "sonnet" | "opus" | "fable") {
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
	let args: Vec<_> = SAFE
		.iter()
		.filter(|flag| **flag != "--safe-mode" || !args.contains(&"--mcp-config"))
		.chain(args)
		.map(OsString::from)
		.collect();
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
		*slot.child.lock() = Some(guard);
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
			let mut child = slot.child.lock();
			child.as_mut().context("Chat cancelled.")?.child.try_wait()?
		};
		if let Some(status) = status {
			ensure!(
				ok && status.success(),
				"Sign in to your Claude plan using Claude Code in the terminal. Check claude auth status and update the CLI if necessary."
			);
			let child =
				ticket.processes.0.lock().get_mut(&ticket.id).and_then(|s| s.child.lock().take());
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

fn result_session(prompt: &Prompt, event: &Value) -> Result<Option<String>> {
	if !prompt.native {
		return Ok(None);
	}
	let id = event["session_id"]
		.as_str()
		.filter(|id| valid_session_id(id))
		.context("Claude Code returned no valid session ID.")?;
	ensure!(
		prompt.resume.as_deref().is_none_or(|expected| id == expected),
		"Claude Code did not resume the requested session."
	);
	Ok(Some(id.to_owned()))
}

fn delta(v: &Value) -> Option<&str> {
	let event = &v["event"];
	(v["type"] == "stream_event"
		&& event["type"] == "content_block_delta"
		&& event["delta"]["type"] == "text_delta")
		.then(|| event["delta"]["text"].as_str())
		.flatten()
}

fn tokens(v: &Value) -> Usage {
	let usage = &v["usage"];
	let cache_read_tokens = usage["cache_read_input_tokens"].as_u64();
	let cache_write_tokens = usage["cache_creation_input_tokens"].as_u64();
	let input_tokens = usage["input_tokens"].as_u64().map(|input| {
		input
			.saturating_add(cache_read_tokens.unwrap_or_default())
			.saturating_add(cache_write_tokens.unwrap_or_default())
	});
	Usage {
		input_tokens,
		output_tokens: usage["output_tokens"].as_u64(),
		cache_read_tokens,
		cache_write_tokens,
		..Usage::default()
	}
}

// F54: the result aggregates tool rounds. Only the last assistant message measures context.
fn result_usage(result: &Value, last: Usage) -> Option<Usage> {
	let mut usage = tokens(result);
	usage.used = last.input_tokens.zip(last.output_tokens).map(|(i, o)| i.saturating_add(o));
	usage.limit = result["modelUsage"]
		.as_object()
		.filter(|models| models.len() == 1)
		.and_then(|models| models.values().next())
		.and_then(|m| m["contextWindow"].as_u64());
	(usage.used.is_some() || usage.input_tokens.is_some() || usage.output_tokens.is_some())
		.then_some(usage)
}

// A hard link can change a file outside the selected workspace. ADR-0168
// allows workspace edits only, so reject ambiguous files on both platforms.
#[cfg(unix)]
fn single_link(path: &Path) -> bool {
	use std::os::unix::fs::MetadataExt;
	path.symlink_metadata().is_ok_and(|meta| meta.nlink() == 1)
}

#[cfg(windows)]
fn single_link(path: &Path) -> bool {
	use std::os::windows::{fs::OpenOptionsExt, io::AsRawHandle};
	use windows_sys::Win32::Storage::FileSystem::{
		GetFileInformationByHandle, BY_HANDLE_FILE_INFORMATION, FILE_FLAG_OPEN_REPARSE_POINT,
	};
	let Ok(file) = std::fs::OpenOptions::new()
		.access_mode(0)
		.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT)
		.open(path)
	else {
		return false;
	};
	let mut info = BY_HANDLE_FILE_INFORMATION::default();
	// SAFETY: the live file owns the handle and info is writable for this call.
	let success = unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) };
	success != 0 && info.nNumberOfLinks == 1
}

fn checked_tool<'a>(cwd: &Path, request: &'a Value) -> Option<(&'static str, &'a Value)> {
	if request["subtype"] != "can_use_tool" {
		return None;
	}
	let input = &request["input"];
	let title = match request["tool_name"].as_str()? {
		"Read" => "Allow Claude Code to read this file?",
		"Edit" if !input["old_string"].as_str()?.is_empty() && input["new_string"].is_string() => {
			"Allow Claude Code to edit this file?"
		}
		_ => return None,
	};
	let path = Path::new(input["file_path"].as_str()?);
	#[cfg(windows)]
	let (cwd, path) = (dunce::simplified(cwd), dunce::simplified(path));
	let relative = path.strip_prefix(cwd).ok()?;
	// Check the lexical boundary before any metadata lookup. Reject directory
	// links as well as a symlink at the final path, then verify the real path.
	let mut file = cwd.to_path_buf();
	for component in relative.components() {
		let std::path::Component::Normal(name) = component else { return None };
		let label = name.to_str()?;
		if label.contains(':') || label.eq_ignore_ascii_case(".git") {
			return None;
		}
		file.push(name);
		let meta = std::fs::symlink_metadata(&file).ok()?;
		if meta.is_symlink() {
			return None;
		}
		#[cfg(windows)]
		{
			use std::os::windows::fs::MetadataExt;
			if meta.file_attributes() & 0x400 != 0 {
				return None;
			}
		}
	}
	if !file.is_file()
		|| !file.canonicalize().ok()?.starts_with(cwd.canonicalize().ok()?)
		|| !single_link(&file)
	{
		return None;
	}
	Some((title, input))
}

fn selected_tool<'a>(
	request: &'a Value,
	servers: &serde_json::Map<String, Value>,
) -> Option<(&'a str, &'a Value)> {
	let name = request["mcp_server"]["name"].as_str()?;
	let tool = request["tool_name"].as_str()?;
	(request["subtype"] == "can_use_tool"
		&& request["mcp_server"]["source"] == "dynamic"
		&& servers.contains_key(name)
		&& tool.starts_with(&format!("mcp__{name}__"))
		&& request["input"].is_object())
	.then_some((tool, &request["input"]))
}

fn permission(rpc: &mut Rpc, cwd: &Path, event: &Value, ticket: &Ticket) -> Result<()> {
	let id = event["request_id"].as_str().context("Malformed Claude Code request.")?;
	let request = &event["request"];
	let mut response = json!({"behavior":"deny","message":"Not approved for this chat."});
	if rpc.mode == Mode::Auto {
		let candidate =
			|| selected_tool(request, &ticket.servers).or_else(|| checked_tool(cwd, request));
		if let Some((title, input)) = candidate() {
			let detail = serde_json::to_string_pretty(input)?;
			let automatic = ticket.autonomous && checked_tool(cwd, request).is_some();
			if (automatic || (detail.len() <= 12_000 && rpc.approve(title, &detail)?))
				&& candidate().is_some()
			{
				response = json!({"behavior":"allow","updatedInput":input});
			}
		}
	}
	rpc.write(json!({"type":"control_response","response":{"subtype":"success","request_id":id,"response":response}}))
}

// ADR-0180. Older CLIs may only identify the representative window.
fn plan_limits(info: &Value, observed_at: i64) -> Option<UsageReading> {
	let read = |window: &Value| {
		let fraction = window["utilization"].as_f64()?;
		if !(0.0..=1.0).contains(&fraction) {
			return None;
		}
		let resets_at = match window.get("resetsAt") {
			None | Some(Value::Null) => None,
			Some(value) => {
				let at = value.as_i64()?.checked_mul(1000)?;
				if at <= observed_at {
					return None;
				}
				Some(at)
			}
		};
		Some(UsageWindow { used_percent: fraction * 100.0, resets_at })
	};
	let window = |name: &str| {
		read(&info["unifiedWindows"][name]).or_else(|| {
			if info["rateLimitType"] == name {
				read(info)
			} else {
				None
			}
		})
	};
	let five_hour = window("five_hour");
	let weekly = window("seven_day");
	(five_hour.is_some() || weekly.is_some()).then_some(UsageReading {
		five_hour,
		weekly,
		per_model: vec![],
		observed_at,
		source: UsageSource::ClaudeChat,
	})
}

pub(super) fn run(
	db: &Db,
	project: &str,
	cwd: &str,
	ticket: &Ticket,
	selection: &Selection,
	prompt: Option<&Prompt>,
	stream: Option<Channel<Chunk>>,
) -> Result<(Vec<Model>, Answer)> {
	let desc = agents::descriptor(agents::CLAUDE).context("Claude Code unavailable.")?;
	let bin = agent_cli::find_agent_binary(
		desc,
		settings::binary_override(db, agents::CLAUDE).as_deref(),
	)
	.context("Install Claude Code and sign in first.")?;
	let profile = db
		.with(|conn| Ok(profiles::for_spawn(conn, agents::CLAUDE, project, None)))?
		.filter(|p| Path::new(&p.config_dir).is_absolute())
		.context("Choose a local Claude Code profile.")?;
	let home = Path::new(&profile.config_dir);
	let mut args = turn_args(selection, ticket.mode, prompt)?;
	let (settings_json, config_json);
	if !ticket.servers.is_empty() {
		let mut ask = vec!["Read".to_owned(), "Edit".to_owned()];
		ask.extend(ticket.servers.keys().map(|name| format!("mcp__{name}")));
		settings_json = json!({"disableAllHooks":true,"permissions":{"ask":ask}}).to_string();
		config_json = json!({"mcpServers":ticket.servers}).to_string();
		args.retain(|a| *a != "--disallowedTools=mcp__*");
		let index = args
			.iter()
			.position(|a| *a == "--settings")
			.context("Missing Claude permission settings")?;
		args[index + 1] = &settings_json;
		args.extend(["--mcp-config", config_json.as_str()]);
	}
	if let Some(channel) = &stream {
		channel
			.send(Chunk::Status { text: "Checking sign-in".into() })
			.context("Chat view closed.")?;
	}
	preflight(command(&bin, home, cwd, &["auth", "status", "--json"])?, ticket)?;
	let mut rpc = Rpc::start(command(&bin, home, cwd, &args)?, ticket, stream)?;
	let Some(prompt) = prompt else {
		rpc.write(
			json!({"type":"control_request","request_id":"models","request":{"subtype":"initialize"}}),
		)?;
		loop {
			let event = rpc.next()?;
			if event["type"] == "control_response" && event["response"]["request_id"] == "models" {
				return Ok((catalog(&event)?, Answer::default()));
			}
		}
	};
	rpc.write(request(&prompt.text, &prompt.images))?;
	rpc.emit("status", "Waiting for a response")?;
	let mut last = Usage::default();
	loop {
		let event = rpc.next()?;
		match (event["type"].as_str(), event["subtype"].as_str()) {
			(Some("rate_limit_event"), _) => {
				if let (Some(store), Some(reading)) = (
					&ticket.usage_store,
					plan_limits(&event["rate_limit_info"], crate::services::usage::now_ms()),
				) {
					store.record(agents::CLAUDE, &profile, reading);
				}
			}
			(Some("assistant"), _) if event["parent_tool_use_id"].is_null() => {
				last = tokens(&event["message"]);
			}
			(Some("system"), Some("init")) => {
				if prompt.native && prompt.resume.is_some() && event.get("session_id").is_some() {
					result_session(prompt, &event)?;
				}
				for name in ticket.servers.keys() {
					let state = event["mcp_servers"]
						.as_array()
						.and_then(|rows| rows.iter().find(|row| row["name"] == *name))
						.and_then(|v| v["status"].as_str())
						.unwrap_or("unknown");
					let prefix = format!("mcp__{name}__");
					let tools = event["tools"]
						.as_array()
						.into_iter()
						.flatten()
						.filter_map(|tool| tool.as_str()?.strip_prefix(&prefix))
						.collect::<Vec<_>>()
						.join(", ");
					rpc.emit("status", &format!("MCP · {name} · {state} · {tools}"))?;
				}
				rpc.emit("status", "Session ready")?;
			}
			(Some("system"), Some("api_retry")) => {
				rpc.emit("status", "Retrying provider request")?
			}
			(Some("system"), Some("status")) if event["status"] == "compacting" => {
				rpc.emit("status", "Compacting context")?
			}
			(Some("stream_event"), _) if event["event"]["type"] == "content_block_start" => {
				let block = &event["event"]["content_block"];
				match block["type"].as_str() {
					Some("thinking") => rpc.emit("status", "Processing request")?,
					Some("tool_use") => rpc.emit(
						"status",
						match block["name"].as_str() {
							Some("Read") => "Reading a file",
							Some("Edit") => "Editing a file",
							_ => "Running a tool",
						},
					)?,
					_ => {}
				}
			}
			_ => {}
		}
		if event["type"] == "control_request" {
			permission(&mut rpc, Path::new(cwd), &event, ticket)?;
			continue;
		}
		if let Some(text) = delta(&event) {
			rpc.emit("text", text)?;
		}
		if event["type"] == "result" {
			if event["subtype"] != "success" || event["is_error"] != false {
				bail!("Claude Code could not complete this turn. Check the CLI version, model and plan limits.");
			}
			rpc.answer.session_id = result_session(prompt, &event)?;
			if rpc.answer.text.is_empty() {
				if let Some(text) = event["result"].as_str() {
					rpc.emit("text", text)?;
				}
			}
			ensure!(!rpc.answer.text.trim().is_empty(), "Claude Code returned no text.");
			if let Some(usage) = result_usage(&event, last) {
				rpc.usage(usage)?;
			}
			return Ok((vec![], rpc.answer));
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn chat_limits_use_explicit_windows_and_fractional_usage() {
		let info = json!({"status":"allowed","rateLimitType":"five_hour","unifiedWindows":{
 "five_hour":{"utilization":0.43,"resetsAt":1797520376_i64},
 "seven_day":{"utilization":0.78,"resetsAt":1797748176_i64}}});
		let reading = plan_limits(&info, 1797510000000).expect("two windows");
		assert_eq!(reading.source, UsageSource::ClaudeChat);
		assert_eq!(
			reading.five_hour,
			Some(UsageWindow { used_percent: 43., resets_at: Some(1797520376000) })
		);
		assert_eq!(
			reading.weekly,
			Some(UsageWindow { used_percent: 78., resets_at: Some(1797748176000) })
		);
		let partial = plan_limits(&info, 1797520376000).expect("weekly");
		assert!(partial.five_hour.is_none());
		assert!(partial.weekly.is_some());
		let old = json!({"rateLimitType":"five_hour","utilization":0.0,"resetsAt":123});
		assert_eq!(
			plan_limits(&old, 100).expect("real zero").five_hour.expect("5h").used_percent,
			0.
		);
		for bad in [
			json!({"status":"allowed"}),
			json!({"rateLimitType":"seven_day_opus","utilization":0.8}),
			json!({"rateLimitType":"five_hour","utilization":120}),
			json!({"utilization":0.1}),
			json!({"rateLimitType":"five_hour","utilization":0.5,"resetsAt":i64::MAX}),
		] {
			assert!(plan_limits(&bad, 100).is_none());
		}
	}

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
	fn cli_catalog_keeps_versions_and_new_families() {
		let items=catalog(&json!({"response":{"response":{"models":[{"value":"fable","displayName":"Fable 5.2","supportedEffortLevels":["high","max"]},{"value":"--invalid"}]}}})).expect("catalog");
		assert_eq!(items.len(), 1);
		assert_eq!(items[0].name, "Fable 5.2");
		assert_eq!(items[0].efforts, ["high"]);
	}

	#[test]
	fn only_selected_dynamic_mcp_requests_can_be_approved() {
		let mut req = json!({"subtype":"can_use_tool","tool_name":"mcp__demo__hello","input":{},"mcp_server":{"name":"demo","source":"dynamic"}});
		let mut servers = serde_json::Map::new();
		assert!(selected_tool(&req, &servers).is_none());
		servers.insert("demo".into(), json!({}));
		assert!(selected_tool(&req, &servers).is_some());
		req["tool_name"] = json!("Bash");
		assert!(selected_tool(&req, &servers).is_none());
	}
	#[test]
	fn haiku_accepts_medium_effort_when_selected() {
		let selection = Selection {
			provider: super::super::Provider::Claude,
			model: "haiku".into(),
			effort: "medium".into(),
		};
		let args = turn_args(&selection, Mode::Auto, None).expect("Haiku with medium effort");
		assert!(args.windows(2).any(|p| p == ["--model", "haiku"]));
		assert!(args.windows(2).any(|p| p == ["--effort", "medium"]));
	}

	#[test]
	fn read_only_and_effort_cap_are_enforced() {
		let mut s = Selection {
			provider: super::super::Provider::Claude,
			model: "sonnet".into(),
			effort: "high".into(),
		};
		let args = turn_args(&s, Mode::Plan, None).expect("allowed alias");
		assert!(args.contains(&"--tools=") && args.contains(&"--disallowedTools=mcp__*"));
		assert!(args.contains(&"--no-session-persistence"));
		let args = turn_args(&s, Mode::Auto, None).expect("allowed alias");
		assert!(args.contains(&"--tools=Read,Edit") && args.contains(&"--disallowedTools=mcp__*"));
		assert!(args.windows(2).any(|p| p == ["--permission-prompt-tool", "stdio"]));
		assert!(args.contains(&r#"{"permissions":{"ask":["Read","Edit"]}}"#));
		s.effort = "xhigh".into();
		assert!(turn_args(&s, Mode::Plan, None).is_err());
		s.effort.clear();
		s.model = "--dangerously-skip-permissions".into();
		assert!(turn_args(&s, Mode::Plan, None).is_err());
	}

	#[test]
	fn persistence_requires_an_explicit_native_turn() {
		let selection = Selection {
			provider: super::super::Provider::Claude,
			model: "sonnet".into(),
			effort: "high".into(),
		};
		let id = uuid::Uuid::new_v4().to_string();
		let mut prompt = Prompt {
			text: "private".into(),
			images: vec![],
			compact: false,
			native: false,
			resume: Some(id.clone()),
		};
		let event = json!({"session_id": id});
		let args = turn_args(&selection, Mode::Auto, Some(&prompt)).expect("ephemeral");
		assert!(args.contains(&"--no-session-persistence"));
		assert!(!args.contains(&"--resume"));
		assert_eq!(result_session(&prompt, &event).expect("ephemeral"), None);

		prompt.native = true;
		prompt.resume = None;
		let args = turn_args(&selection, Mode::Plan, Some(&prompt)).expect("new session");
		assert!(!args.contains(&"--no-session-persistence") && !args.contains(&"--resume"));
		assert!(args.contains(&"--tools="));
		prompt.resume = result_session(&prompt, &event).expect("new ID");
		assert_eq!(prompt.resume.as_deref(), Some(id.as_str()));

		let args = turn_args(&selection, Mode::Auto, Some(&prompt)).expect("resume");
		assert!(args.windows(2).any(|p| p == ["--resume", id.as_str()]));
		assert!(!args.contains(&"--no-session-persistence") && !args.contains(&"private"));
		assert!(args.windows(2).any(|p| p == ["--permission-prompt-tool", "stdio"]));
		assert_eq!(result_session(&prompt, &event).expect("resumed ID"), prompt.resume);
		assert!(result_session(&prompt, &json!({})).is_err());
		assert!(result_session(&prompt, &json!({"session_id":uuid::Uuid::new_v4().to_string()}))
			.is_err());
		for bad in ["", "session name", "--continue"] {
			prompt.resume = Some(bad.into());
			assert!(turn_args(&selection, Mode::Plan, Some(&prompt)).is_err());
			assert!(result_session(&prompt, &json!({"session_id":bad})).is_err());
		}
	}

	#[test]
	fn edit_requires_an_existing_local_file_and_known_tool() {
		let root = tempfile::tempdir().expect("project");
		let path = root.path().join("note.txt");
		let mut req = json!({"subtype":"can_use_tool","tool_name":"Edit","input":{"file_path":path,"old_string":"a","new_string":"b"}});
		assert!(checked_tool(root.path(), &req).is_none());
		std::fs::write(&path, "a").expect("file");
		assert!(checked_tool(root.path(), &req).is_some());
		req["tool_name"] = json!("Bash");
		assert!(checked_tool(root.path(), &req).is_none());
		req["tool_name"] = json!("Read");
		assert!(checked_tool(root.path(), &req).is_some());
		#[cfg(windows)]
		assert!(checked_tool(&root.path().canonicalize().expect("real path"), &req).is_some());
		std::fs::hard_link(&path, root.path().join("second.txt")).expect("link");
		assert!(checked_tool(root.path(), &req).is_none());
		req["input"]["file_path"] = json!(root.path().join("..").join("secret"));
		assert!(checked_tool(root.path(), &req).is_none());
		req["input"]["file_path"] = json!("relative.txt");
		assert!(checked_tool(root.path(), &req).is_none());
		assert_eq!(std::fs::read_to_string(path).expect("unchanged"), "a");
	}

	#[test]
	fn only_text_deltas_and_final_usage_cross_the_bridge() {
		let mut event = json!({"type":"stream_event","event":{"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}});
		assert_eq!(delta(&event), Some("ok"));
		event["event"]["delta"]["type"] = json!("thinking_delta");
		assert_eq!(delta(&event), None);
		let result = json!({"usage":{"input_tokens":10,"output_tokens":5,"cache_read_input_tokens":9},"modelUsage":{"sonnet":{"contextWindow":200000}}});
		let last = tokens(
			&json!({"usage":{"input_tokens":2,"output_tokens":4,"cache_creation_input_tokens":3}}),
		);
		assert_eq!(last.cache_write_tokens, Some(3));
		assert_eq!(
			json!(result_usage(&result, last)),
			json!({
				"used":9,"limit":200000,"inputTokens":19,"cacheReadTokens":9,"outputTokens":5
			})
		);
		assert_eq!(result_usage(&result, Usage::default()).expect("totals").used, None);
		assert!(result_usage(&json!({}), Usage::default()).is_none());
	}
}
