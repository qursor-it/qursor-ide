//! ACP v1 for F54. Authentication stays with the CLI (ADR-0165).

use super::{Mode, Model, Prompt, Provider, Rpc, Selection};
use anyhow::{bail, ensure, Context, Result};
use serde_json::{json, Value};

fn option<'a>(session: &'a Value, category: &str) -> Option<&'a Value> {
	session["configOptions"]
		.as_array()?
		.iter()
		.find(|item| item["category"] == category || item["id"] == category)
}

/// ACP select options are either flat or grouped one level deep.
fn choices(config: &Value) -> impl Iterator<Item = (&str, &str)> {
	config["options"]
		.as_array()
		.into_iter()
		.flatten()
		.flat_map(|item| {
			item["options"].as_array().map_or_else(|| std::slice::from_ref(item), Vec::as_slice)
		})
		.filter_map(|item| {
			let value = item["value"].as_str().filter(|v| !v.is_empty())?;
			Some((value, item["name"].as_str().unwrap_or(value)))
		})
}

fn models(session: &Value, provider: Provider) -> Result<Vec<Model>> {
	let model = option(session, "model").context("The CLI did not expose a model selector.")?;
	let models: Vec<_> = choices(model)
		.filter(|(id, _)| {
			provider == Provider::Antigravity
				|| id.strip_prefix("opencode-go/").is_some_and(|id| !id.is_empty())
		})
		.map(|(id, name)| {
			// The effort selector describes the active model only.
			let efforts = option(session, "thought_level")
				.filter(|_| model["currentValue"] == id)
				.into_iter()
				.flat_map(choices)
				.map(|(value, _)| value.to_owned())
				.collect();
			Model { id: id.into(), name: name.into(), efforts }
		})
		.collect();
	if models.is_empty() {
		match provider {
			Provider::Opencode => bail!("Connect OpenCode Go in the OpenCode CLI first."),
			_ => bail!("No Antigravity models available. Check your CLI sign-in."),
		}
	}
	Ok(models)
}

fn select(
	rpc: &mut Rpc,
	session: &mut Value,
	session_id: &str,
	category: &str,
	value: &str,
) -> Result<()> {
	let config = option(session, category).context("This option is no longer available.")?;
	ensure!(choices(config).any(|(id, _)| id == value), "Unavailable ACP option.");
	if config["currentValue"] != value {
		let id = config["id"].as_str().context("Missing ACP config ID.")?;
		*session = rpc.request(
			"session/set_config_option",
			json!({"sessionId":session_id,"configId":id,"value":value}),
		)?;
		ensure!(
			option(session, category).is_some_and(|item| item["currentValue"] == value),
			"The CLI did not confirm the requested option."
		);
	}
	Ok(())
}

fn selected_model<'a>(selection: &'a Selection, session: &'a Value) -> Result<&'a str> {
	let id = if selection.provider == Provider::Antigravity && selection.model.is_empty() {
		option(session, "model")
			.and_then(|m| m["currentValue"].as_str())
			.context("Select an Antigravity model.")?
	} else {
		&selection.model
	};
	ensure!(
		models(session, selection.provider)?.iter().any(|m| m.id == id),
		"Select an available model for your plan."
	);
	Ok(id)
}

// F54.2 needs a silent resume. ACP's separate loadSession capability replays history.
fn session_request(
	init: &Value,
	cwd: &str,
	prompt: Option<&Prompt>,
) -> Result<(&'static str, Value, bool)> {
	let resumable = prompt.is_some_and(|p| p.native)
		&& init["agentCapabilities"]["sessionCapabilities"]["resume"].is_object();
	let mut params = json!({"cwd":cwd,"mcpServers":[]});
	if let Some(id) = prompt.and_then(|p| p.resume.as_deref()) {
		ensure!(resumable, "This ACP agent cannot resume the saved session.");
		ensure!(!id.trim().is_empty(), "Missing ACP session ID.");
		params["sessionId"] = json!(id);
		Ok(("session/resume", params, true))
	} else {
		Ok(("session/new", params, resumable))
	}
}

fn session_id(session: &Value, resume: Option<&str>) -> Result<String> {
	if let Some(id) = resume {
		// ACP v1 allows the resume response to omit the session ID.
		ensure!(
			session.get("sessionId").is_none() || session["sessionId"] == id,
			"The CLI resumed a different session."
		);
		return Ok(id.to_owned());
	}
	session["sessionId"]
		.as_str()
		.filter(|v| !v.trim().is_empty())
		.map(str::to_owned)
		.context("Missing ACP session ID.")
}

pub(super) fn run(
	rpc: &mut Rpc,
	cwd: &str,
	selection: &Selection,
	prompt: Option<&Prompt>,
) -> Result<Vec<Model>> {
	let init = rpc.request("initialize", json!({"protocolVersion":1,"clientCapabilities":{}}))?;
	ensure!(init["protocolVersion"] == 1, "Unsupported ACP protocol version.");
	let (method, params, resumable) = session_request(&init, cwd, prompt)?;
	let mut session = rpc.request(method, params)?;
	let Some(prompt) = prompt else {
		return models(&session, selection.provider);
	};
	ensure!(
		prompt.images.is_empty()
			|| init["agentCapabilities"]["promptCapabilities"]["image"] == true,
		"This ACP agent does not accept images."
	);
	let sid = session_id(&session, prompt.resume.as_deref())?;
	let model = selected_model(selection, &session)?.to_owned();
	if let Some(mode) = option(&session, "mode") {
		let requested = match selection.provider {
			Provider::Opencode if rpc.mode == Mode::Auto => "build",
			Provider::Opencode => "plan",
			_ if rpc.autonomous
				&& rpc.mode == Mode::Auto
				&& choices(mode).any(|(v, _)| v == "auto") =>
			{
				"auto"
			}
			_ if rpc.mode == Mode::Plan && choices(mode).any(|(v, _)| v == "plan") => "plan",
			_ => "default",
		};
		if choices(mode).any(|(v, _)| v == requested) {
			select(rpc, &mut session, &sid, "mode", requested)?;
		} else {
			ensure!(
				!matches!(
					mode["currentValue"].as_str(),
					Some(
						"auto"
							| "acceptEdits"
							| "bypassPermissions"
							| "yolo"
							| "auto-edit"
							| "auto-approve"
					)
				),
				"Disable automatic permissions in the agent settings first."
			);
		}
	}
	select(rpc, &mut session, &sid, "model", &model)?;
	if !selection.effort.is_empty() {
		select(rpc, &mut session, &sid, "thought_level", &selection.effort)?;
	}
	ensure!(
		option(&session, "model").is_some_and(|m| m["currentValue"] == model),
		"The CLI changed models. Review the selection and retry."
	);
	let mut content = vec![json!({"type":"text","text":prompt.text})];
	content.extend(
		prompt
			.images
			.iter()
			.map(|img| json!({"type":"image","data":img.data,"mimeType":img.mime_type})),
	);
	let result = rpc.request("session/prompt", json!({"sessionId":sid,"prompt":content}))?;
	match result["stopReason"].as_str() {
		Some("end_turn") => {
			rpc.answer.session_id = resumable.then_some(sid);
			Ok(Vec::new())
		}
		Some("cancelled") => bail!("Turn cancelled."),
		Some("refusal") => bail!("The agent declined this request."),
		Some("max_tokens" | "max_turn_requests") => bail!("The agent reached its turn limit."),
		_ => bail!("The agent did not confirm completion."),
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn native_sessions_require_opt_in_and_the_resume_capability() -> Result<()> {
		let init = json!({"agentCapabilities":{"sessionCapabilities":{"resume":{}}}});
		let mut prompt = Prompt {
			text: "follow-up".into(),
			images: vec![],
			compact: false,
			native: false,
			resume: None,
		};
		let fresh = ("session/new", json!({"cwd":"/repo","mcpServers":[]}), false);
		assert_eq!(session_request(&init, "/repo", None)?, fresh);
		assert_eq!(session_request(&init, "/repo", Some(&prompt))?, fresh);
		prompt.native = true;
		assert_eq!(
			session_request(&init, "/repo", Some(&prompt))?,
			("session/new", fresh.1.clone(), true)
		);
		for unsupported in [
			json!({"agentCapabilities":{"loadSession":true}}),
			json!({"agentCapabilities":{"sessionCapabilities":{"resume":false}}}),
		] {
			assert_eq!(session_request(&unsupported, "/repo", Some(&prompt))?, fresh);
			prompt.resume = Some("saved".into());
			assert!(session_request(&unsupported, "/repo", Some(&prompt)).is_err());
			prompt.resume = None;
		}
		prompt.resume = Some("saved".into());
		assert_eq!(
			session_request(&init, "/repo", Some(&prompt))?,
			("session/resume", json!({"cwd":"/repo","mcpServers":[],"sessionId":"saved"}), true)
		);
		prompt.native = false;
		assert!(session_request(&init, "/repo", Some(&prompt)).is_err());
		Ok(())
	}

	#[test]
	fn resume_keeps_the_requested_id_and_requires_model_options() -> Result<()> {
		let session = json!({"sessionId":"saved"});
		assert_eq!(session_id(&session, None)?, "saved");
		assert_eq!(session_id(&session, Some("saved"))?, "saved");
		assert!(session_id(&session, Some("other")).is_err());
		assert!(session_id(&json!({}), None).is_err());
		assert_eq!(session_id(&json!({}), Some("saved"))?, "saved");
		let selection = Selection {
			provider: Provider::Opencode,
			model: "opencode-go/a".into(),
			effort: String::new(),
		};
		assert!(selected_model(&selection, &json!({})).is_err());
		Ok(())
	}

	#[test]
	fn go_requires_an_explicit_advertised_subscription_model() {
		let session = json!({"configOptions":[{
			"id":"model", "category":"model", "currentValue":"opencode-go/a",
			"options":[{"value":"other/a"},{"value":"opencode-go/a","name":"A"},{"value":"opencode-go/b"}]
		},{
			"id":"effort","category":"thought_level","options":[{"value":"low"},{"value":"high"}]
		}]});
		let listed = models(&session, Provider::Opencode).expect("Go models");
		assert_eq!(listed.len(), 2);
		assert_eq!(listed[0].efforts, ["low", "high"]);
		assert!(listed[1].efforts.is_empty());
		for id in ["", "other/a", "opencode-go/unlisted"] {
			let selection =
				Selection { provider: Provider::Opencode, model: id.into(), effort: String::new() };
			assert!(selected_model(&selection, &session).is_err());
		}
	}

	#[test]
	fn agy_default_must_be_present_in_the_grouped_catalog() {
		let mut session = json!({"configOptions":[{
			"id":"model","currentValue":"gemini",
			"options":[{"group":"google","options":[{"value":"gemini","name":"Gemini"}]}]
		}]});
		let selection = Selection {
			provider: Provider::Antigravity,
			model: String::new(),
			effort: String::new(),
		};
		assert_eq!(selected_model(&selection, &session).expect("active model"), "gemini");
		session["configOptions"][0]["currentValue"] = json!("lost");
		assert!(selected_model(&selection, &session).is_err());
		assert!(models(&session, Provider::Opencode).is_err());
	}
}
