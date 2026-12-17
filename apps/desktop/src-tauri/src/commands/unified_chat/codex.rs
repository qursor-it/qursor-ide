//! Codex app-server subscription turns. Never switch to a key or another backend.
use super::{attachments, Mode, Model, Prompt, Rpc, Selection, Usage};
use anyhow::{ensure, Context, Result};
use locus_core::services::hash::sha256_hex;
use serde_json::{json, Value};

fn tokens(usage: &Value) -> Option<Usage> {
	let last = &usage["last"];
	Some(Usage {
		used: Some(last["totalTokens"].as_u64()?),
		limit: usage["modelContextWindow"].as_u64(),
		input_tokens: last["inputTokens"].as_u64(),
		output_tokens: last["outputTokens"].as_u64(),
		cache_read_tokens: last["cachedInputTokens"].as_u64(),
		cache_write_tokens: last["cacheWriteInputTokens"].as_u64(),
		reasoning_tokens: last["reasoningOutputTokens"].as_u64(),
		..Usage::default()
	})
}

const RESUME_ERROR: &str = "Cannot resume this Codex thread. Restore the original ChatGPT account, folder, model and mode or start a new chat.";

fn resume_id(native: bool, resume: Option<&str>) -> Result<Option<&str>> {
	let Some(value) = resume else { return Ok(None) };
	let (id, fingerprint) = value.rsplit_once('-').context(RESUME_ERROR)?;
	ensure!(
		native
			&& uuid::Uuid::parse_str(id).is_ok()
			&& fingerprint.len() == 64
			&& fingerprint.bytes().all(|b| b.is_ascii_hexdigit()),
		RESUME_ERROR
	);
	Ok(Some(id))
}

// F54: thread/read has no owner field. Bind the reference to the CLI's ChatGPT
// identity and effective settings without persisting an email or workspace name.
fn session_id(
	thread: &Value,
	account: &Value,
	cwd: &str,
	model: &str,
	mode: Mode,
) -> Result<String> {
	let id = thread["id"].as_str().context(RESUME_ERROR)?;
	let active = thread["model"].as_str().filter(|s| !s.is_empty()).context(RESUME_ERROR)?;
	let email = account["account"]["email"].as_str().filter(|s| !s.trim().is_empty()).context(
		"Codex could not confirm the ChatGPT account. Sign in again or disable native sessions.",
	)?;
	ensure!(
		uuid::Uuid::parse_str(id).is_ok()
			&& thread["ephemeral"] == false
			&& thread["cwd"] == cwd
			&& thread["modelProvider"] == "openai"
			&& (model.is_empty() || active == model),
		RESUME_ERROR
	);
	let identity =
		(id, email, &account["account"]["workspaceName"], cwd, active, mode.codex_flags());
	Ok(format!("{id}-{}", sha256_hex(&serde_json::to_vec(&identity)?)))
}

fn check_account(account: &Value) -> Result<()> {
	ensure!(
		account["account"]["type"] == "chatgpt",
		"Sign into Codex with ChatGPT in the project's profile. Unified Chat requires a ChatGPT account."
	);
	Ok(())
}

impl Mode {
	pub(super) fn codex_flags(self) -> (&'static str, &'static str) {
		match self {
			Self::Plan => ("read-only", "never"),
			Self::Auto => ("workspace-write", "on-request"),
			Self::Full => ("danger-full-access", "never"),
		}
	}
}
fn check_thread(start: &Value, requested: &str, mode: Mode) -> Result<()> {
	let sandbox = &start["sandbox"];
	if mode == Mode::Full {
		ensure!(sandbox["type"] == "dangerFullAccess", "Codex did not confirm Full Access.");
	} else if mode == Mode::Auto {
		ensure!(
			sandbox["type"] == "workspaceWrite",
			"Codex could not enable workspace edits. Check its local sandbox setup or use Plan."
		);
		ensure!(
			sandbox["writableRoots"].as_array().is_some_and(Vec::is_empty),
			"Codex requested extra writable folders. Check the selected profile or use Plan."
		);
	} else {
		ensure!(sandbox["type"] == "readOnly", "Codex did not confirm read-only access.");
	}
	ensure!(
		start["modelProvider"] == "openai"
			&& start["approvalPolicy"] == mode.codex_flags().1
			&& (mode != Mode::Auto || start["approvalsReviewer"] == "user")
			&& (mode == Mode::Full || sandbox["networkAccess"] != true),
		"Codex did not confirm the requested provider, sandbox and approval policy."
	);
	ensure!(
		requested.is_empty() || start["model"] == requested,
		"Codex changed the requested model. Review the selection and retry."
	);
	Ok(())
}

fn effort<'a>(model: &'a Model, requested: &'a str, list: &'a Value) -> Option<&'a str> {
	let default = list["data"].as_array()?.iter().find(|m| m["model"] == model.id)?
		["defaultReasoningEffort"]
		.as_str();
	let desired = if requested.is_empty() { default.unwrap_or("medium") } else { requested };
	std::iter::once(desired)
		.chain(["high", "medium", "low", "minimal", "none"])
		.find(|v| model.efforts.iter().any(|e| e.as_str() == *v))
}

fn catalog(v: &Value) -> Vec<Model> {
	v["data"]
		.as_array()
		.into_iter()
		.flatten()
		.filter_map(|m| {
			if m["hidden"] == true {
				return None;
			}
			let id = m["model"].as_str().filter(|id| !id.is_empty())?;
			let efforts = m["supportedReasoningEfforts"]
				.as_array()
				.into_iter()
				.flatten()
				.filter_map(|e| e["reasoningEffort"].as_str())
				.filter(|e| matches!(*e, "none" | "minimal" | "low" | "medium" | "high"))
				.map(str::to_owned)
				.collect::<Vec<_>>();
			if efforts.is_empty()
				&& m["supportedReasoningEfforts"]
					.as_array()
					.is_some_and(|options| !options.is_empty())
			{
				return None;
			}
			Some(Model {
				id: id.into(),
				name: match m["displayName"].as_str() {
					Some(name) if !name.is_empty() && !name.eq_ignore_ascii_case(id) => {
						format!("{name} · {id}")
					}
					_ => id.into(),
				},
				efforts,
			})
		})
		.collect()
}

pub(super) fn compact(rpc: &mut Rpc, thread: &str) -> Result<()> {
	rpc.request("thread/compact/start", json!({"threadId": thread}))?;
	// The empty start response acknowledges the request without identifying a turn.
	let mut completed = None;
	let mut reports = std::collections::HashMap::new();
	loop {
		let event = rpc.next()?;
		let p = &event["params"];
		if p["threadId"] != thread {
			continue;
		}
		match event["method"].as_str() {
			Some("thread/tokenUsage/updated") => {
				if let (Some(id), Some(usage)) = (p["turnId"].as_str(), tokens(&p["tokenUsage"])) {
					reports.insert(id.to_owned(), usage);
				}
			}
			Some("item/completed") if p["item"]["type"] == "contextCompaction" => {
				completed = p["turnId"].as_str().map(str::to_owned);
			}
			Some("turn/completed") => {
				let id = p["turn"]["id"].as_str().unwrap_or_default();
				ensure!(
					p["turn"]["status"] == "completed"
						&& !id.is_empty()
						&& completed.as_deref() == Some(id),
					"Codex could not confirm context compaction."
				);
				if let Some(usage) = reports.remove(id) {
					rpc.usage(usage)?;
				}
				return rpc.emit("text", "Codex compacted the native context.");
			}
			_ => {}
		}
	}
}

pub(super) fn run(
	rpc: &mut Rpc,
	cwd: &str,
	s: &Selection,
	prompt: Option<&Prompt>,
	home: Option<&std::path::Path>,
	servers: &serde_json::Map<String, Value>,
) -> Result<Vec<Model>> {
	rpc.request(
		"initialize",
		json!({"clientInfo":{"name":"locus","version":env!("CARGO_PKG_VERSION")}}),
	)?;
	rpc.write(json!({"jsonrpc":"2.0","method":"initialized"}))?;
	let account = rpc.request("account/read", json!({"refreshToken":false}))?;
	check_account(&account)?;
	let mut list = rpc.request("model/list", json!({"limit":100,"modelProvider":"openai"}))?;
	let mut seen = std::collections::HashSet::new();
	while let Some(cursor) = list["nextCursor"].as_str().filter(|v| !v.is_empty()) {
		ensure!(
			seen.len() < 32 && seen.insert(cursor.to_owned()),
			"Invalid Codex model pagination."
		);
		let mut page = rpc
			.request("model/list", json!({"limit":100,"modelProvider":"openai","cursor":cursor}))?;
		list["data"]
			.as_array_mut()
			.context("Missing Codex catalog")?
			.append(page["data"].as_array_mut().context("Missing Codex page")?);
		list["nextCursor"] = page["nextCursor"].take();
	}
	let models = catalog(&list);
	ensure!(!models.is_empty(), "No Codex models available for this ChatGPT account.");
	let Some(prompt) = prompt else { return Ok(models) };
	let model = models.iter().find(|m| m.id == s.model);
	ensure!(s.model.is_empty() || model.is_some(), "Select an available Codex model.");
	ensure!(
		s.effort.is_empty() || model.is_some_and(|m| m.efforts.contains(&s.effort)),
		"Select a supported reasoning level."
	);
	let (sandbox, approval) = rpc.mode.codex_flags();
	let mut options = json!({
		"cwd": cwd,
		"modelProvider": "openai",
		"approvalPolicy": approval,
		"approvalsReviewer": "user",
		"sandbox": sandbox,
		"config": {
			"web_search": "disabled",
			"mcp_servers": servers,
			"features.multi_agent": false,
			"sandbox_workspace_write": {
				"network_access": false,
				"writable_roots": [],
				"exclude_slash_tmp": true,
				"exclude_tmpdir_env_var": true
			}
		}
	});
	if !s.model.is_empty() {
		options["model"] = json!(s.model);
	}
	let resume = prompt.resume.as_deref();
	let start = if let Some(id) = resume_id(prompt.native, resume)? {
		// Check the saved metadata before applying any overrides to a resumed thread.
		let saved = rpc
			.request("thread/read", json!({"threadId": id, "includeTurns": false}))
			.context(RESUME_ERROR)?;
		let reference = session_id(&saved["thread"], &account, cwd, &s.model, rpc.mode)?;
		ensure!(resume == Some(reference.as_str()), RESUME_ERROR);
		options["model"] = saved["thread"]["model"].clone();
		options["threadId"] = json!(id);
		options["excludeTurns"] = json!(true);
		rpc.request("thread/resume", options).context(RESUME_ERROR)?
	} else {
		options["ephemeral"] = json!(!prompt.native);
		rpc.request("thread/start", options)?
	};
	check_thread(&start, &s.model, rpc.mode)?;
	if !servers.is_empty() {
		let status =
			rpc.request("mcpServerStatus/list", json!({"threadId":start["thread"]["id"]}))?;
		for name in servers.keys() {
			let row = status["data"]
				.as_array()
				.and_then(|rows| rows.iter().find(|row| row["name"] == *name));
			let state = row.and_then(|v| v["runtimeStatus"].as_str()).unwrap_or("unknown");
			let names = row
				.and_then(|v| v["tools"].as_object())
				.map(|m| m.keys().cloned().collect::<Vec<_>>().join(", "))
				.unwrap_or_default();
			rpc.emit("status", &format!("MCP · {name} · {state} · {names}"))?;
		}
	}
	let session = if prompt.native {
		let policy = &start["sandbox"];
		ensure!(
			start["cwd"] == cwd && (rpc.mode == Mode::Full || (policy["networkAccess"] == false
				&& (rpc.mode == Mode::Plan
					|| (policy["excludeSlashTmp"] == true && policy["excludeTmpdirEnvVar"] == true)))),
			"Codex could not confirm the requested folder and sandbox. Check the profile or use Plan."
		);
		let effective = start["model"].as_str().context(RESUME_ERROR)?;
		let reference = session_id(&start["thread"], &account, cwd, effective, rpc.mode)?;
		ensure!(resume.is_none() || resume == Some(reference.as_str()), RESUME_ERROR);
		Some(reference)
	} else {
		None
	};
	let active = models
		.iter()
		.find(|m| start["model"] == m.id)
		.context("Choose an available Codex model.")?;
	let thread = start["thread"]["id"].as_str().context("Missing Codex thread.")?;
	if prompt.compact {
		ensure!(resume.is_some() && session.is_some(), RESUME_ERROR);
		compact(rpc, thread)?;
		rpc.answer.session_id = session;
		return Ok(Vec::new());
	}
	if !prompt.images.is_empty() {
		let supports_images = list["data"]
			.as_array()
			.into_iter()
			.flatten()
			.find(|m| m["model"] == active.id)
			.and_then(|m| m["inputModalities"].as_array())
			.is_some_and(|modes| modes.iter().any(|mode| mode == "image"));
		ensure!(supports_images, "Choose a Codex model that accepts images.");
	}
	let mut input = vec![json!({"type":"text","text":prompt.text})];
	input.extend(prompt.images.iter().map(
		|img| json!({"type":"image","url":format!("data:{};base64,{}",img.mime_type,img.data)}),
	));
	let mut params = json!({"threadId":thread,"input":input});
	if let Some(level) = effort(active, &s.effort, &list) {
		params["effort"] = json!(level);
	}
	let response = rpc.request("turn/start", params)?;
	let turn = response["turn"]["id"].as_str().context("Missing Codex turn.")?;
	rpc.enable_steering(thread, turn)?;
	let mut streamed = std::collections::HashSet::new();
	loop {
		let v = rpc.next()?;
		let p = &v["params"];
		if p["threadId"] != thread {
			continue;
		}
		if v["method"] == "turn/completed" && p["turn"]["id"] == turn {
			ensure!(
				p["turn"]["status"] == "completed",
				"Codex did not complete the turn. Check the selected model and quota."
			);
			break;
		}
		if p["turnId"] != turn {
			continue;
		}
		match v["method"].as_str() {
			Some("item/started") if p["item"]["type"] == "reasoning" => {
				rpc.emit("status", "Processing request")?
			}
			Some("item/started") if p["item"]["type"] == "webSearch" => {
				rpc.emit("status", "Searching the web")?
			}
			Some("item/started") if p["item"]["type"] == "imageGeneration" => {
				rpc.emit("status", "Generating an image")?
			}
			Some("error") if p["willRetry"] == true => {
				rpc.emit("status", "Retrying provider request")?
			}
			Some("thread/tokenUsage/updated") => {
				if let Some(usage) = tokens(&p["tokenUsage"]) {
					rpc.usage(usage)?;
				}
			}
			Some("item/completed")
				if p["item"]["type"] == "imageGeneration" && p["item"]["status"] == "completed" =>
			{
				if let Some(data) = p["item"]["result"].as_str() {
					rpc.image(data, None)?;
				} else if let (Some(home), Some(path)) = (home, p["item"]["savedPath"].as_str()) {
					match attachments::codex_image(home, thread, std::path::Path::new(path)) {
						Ok(data) => rpc.image(&data, None)?,
						Err(_) => {
							rpc.emit("tool", "Generated image unavailable in this thread.")?
						}
					}
				}
			}
			Some("item/agentMessage/delta") => {
				streamed.insert(p["itemId"].as_str().unwrap_or_default().to_owned());
				rpc.emit("text", p["delta"].as_str().unwrap_or_default())?;
			}
			Some("item/completed")
				if p["item"]["type"] == "agentMessage"
					&& !streamed.contains(p["item"]["id"].as_str().unwrap_or_default()) =>
			{
				rpc.emit("text", p["item"]["text"].as_str().unwrap_or_default())?;
			}
			Some("item/started")
				if matches!(
					p["item"]["type"].as_str(),
					Some("commandExecution" | "fileChange" | "mcpToolCall")
				) =>
			{
				rpc.emit(
					"status",
					match p["item"]["type"].as_str() {
						Some("commandExecution") => "Running a command",
						Some("fileChange") => "Editing files",
						_ => "Calling an MCP tool",
					},
				)?;
			}
			_ => {}
		}
	}
	rpc.answer.session_id = session;
	Ok(Vec::new())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_the_latest_context_snapshot_is_reported() {
		let event = json!({
			"total":{"totalTokens":9000},
			"last":{"totalTokens":100,"inputTokens":80,"cachedInputTokens":30,"cacheWriteInputTokens":12,"outputTokens":20,"reasoningOutputTokens":0},
			"modelContextWindow":128000
		});
		assert_eq!(
			json!(tokens(&event)),
			json!({
				"used":100,"limit":128000,"inputTokens":80,"cacheReadTokens":30,"cacheWriteTokens":12,
				"outputTokens":20,"reasoningTokens":0
			})
		);
		assert!(tokens(&json!({"total":{"totalTokens":9000}})).is_none());
	}

	#[test]
	fn native_references_bind_the_account_workspace_and_execution_settings() -> Result<()> {
		let id = "01a27f6d-85a2-7ad1-bf4b-eb088af3059f";
		let thread =
			json!({"id":id,"cwd":"/repo","ephemeral":false,"modelProvider":"openai","model":"a"});
		let mut account =
			json!({"account":{"type":"chatgpt","email":"a@example.test","workspaceName":"one"}});
		let token = session_id(&thread, &account, "/repo", "a", Mode::Plan)?;
		assert_eq!(resume_id(true, Some(&token))?, Some(id));
		assert!(!token.contains("example"));
		assert!(resume_id(false, Some(&token)).is_err());
		assert!(resume_id(true, Some(id)).is_err());
		assert_eq!(resume_id(false, None)?, None);
		assert_eq!(resume_id(true, None)?, None);
		assert_eq!(token, session_id(&thread, &account, "/repo", "", Mode::Plan)?);
		assert_ne!(token, session_id(&thread, &account, "/repo", "a", Mode::Auto)?);
		assert!(session_id(&thread, &account, "/other", "a", Mode::Plan).is_err());
		assert!(session_id(&thread, &account, "/repo", "b", Mode::Plan).is_err());
		for (key, value) in
			[("ephemeral", json!(true)), ("modelProvider", json!("other")), ("model", Value::Null)]
		{
			let mut changed = thread.clone();
			changed[key] = value;
			assert!(session_id(&changed, &account, "/repo", "", Mode::Plan).is_err());
		}
		account["account"]["workspaceName"] = json!("two");
		assert_ne!(token, session_id(&thread, &account, "/repo", "a", Mode::Plan)?);
		account["account"]["workspaceName"] = json!("one");
		account["account"]["email"] = json!("b@example.test");
		assert_ne!(token, session_id(&thread, &account, "/repo", "a", Mode::Plan)?);
		account["account"]["email"] = Value::Null;
		assert!(session_id(&thread, &account, "/repo", "a", Mode::Plan).is_err());
		Ok(())
	}

	#[test]
	fn full_access_requires_the_requested_policy() {
		assert_eq!(Mode::Full.codex_flags(), ("danger-full-access", "never"));
		let mut start = json!({"modelProvider":"openai","approvalPolicy":"never","sandbox":{"type":"dangerFullAccess"}});
		assert!(check_thread(&start, "", Mode::Full).is_ok());
		assert!(check_thread(&start, "", Mode::Plan).is_err());
		assert!(check_thread(&start, "", Mode::Auto).is_err());
		start["sandbox"]["type"] = json!("workspaceWrite");
		assert!(check_thread(&start, "", Mode::Full).is_err());
	}

	#[test]
	fn subscription_and_explicit_thread_settings_are_required() {
		assert!(check_account(&json!({"account":{"type":"chatgpt"}})).is_ok());
		assert!(check_account(&json!({"account":{"type":"apiKey"}})).is_err());
		assert!(check_account(&json!({"account":null})).is_err());
		let mut thread = json!({"model":"a","modelProvider":"openai","approvalPolicy":"never","sandbox":{"type":"readOnly"}});
		assert!(check_thread(&thread, "a", Mode::Plan).is_ok());
		assert!(check_thread(&thread, "b", Mode::Plan).is_err());
		thread["modelProvider"] = json!("other");
		assert!(check_thread(&thread, "a", Mode::Plan).is_err());
		thread["modelProvider"] = json!("openai");
		thread["sandbox"]["type"] = json!("workspaceWrite");
		thread["sandbox"]["writableRoots"] = json!([]);
		assert!(check_thread(&thread, "a", Mode::Auto).is_err());
		thread["approvalPolicy"] = json!("on-request");
		thread["approvalsReviewer"] = json!("auto_review");
		assert!(check_thread(&thread, "a", Mode::Auto).is_err());
		thread["approvalsReviewer"] = json!("user");
		assert!(check_thread(&thread, "a", Mode::Auto).is_ok());
		thread["sandbox"]["writableRoots"] = json!(["/another-project"]);
		assert!(check_thread(&thread, "a", Mode::Auto).is_err());
		thread["sandbox"]["writableRoots"] = json!([]);
		thread["sandbox"]["networkAccess"] = json!(true);
		assert!(check_thread(&thread, "a", Mode::Auto).is_err());
		assert!(check_thread(&thread, "a", Mode::Plan).is_err());
	}

	#[test]
	fn a_high_cli_default_is_capped_even_when_no_effort_is_selected() {
		let list = json!({"data":[{"model":"a","defaultReasoningEffort":"xhigh","supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"low"},{"reasoningEffort":"xhigh"}]},{"model":"b","supportedReasoningEfforts":[{"reasoningEffort":"xhigh"}]}]});
		let models = catalog(&list);
		assert_eq!(models.len(), 1);
		assert_eq!(effort(&models[0], "", &list), Some("high"));
		assert_eq!(effort(&models[0], "low", &list), Some("low"));
	}
	#[test]
	fn catalog_uses_cli_identifiers_and_caps_reasoning() {
		let models = catalog(
			&json!({"data":[{"model":"hidden","hidden":true},{"model":"visible","displayName":"Visible","supportedReasoningEfforts":[{"reasoningEffort":"high"},{"reasoningEffort":"xhigh"}]}]}),
		);
		assert_eq!(models.len(), 1);
		assert_eq!(models[0].efforts, ["high"]);
	}
}
