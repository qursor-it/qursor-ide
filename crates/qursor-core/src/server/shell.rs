//! `qursor-core phones`: list and revoke phones from the server's shell
//! (ADR-0146, F52). With a core running, it asks the core, so a revoked phone's
//! live connections close; with none, it takes the data folder's lock and edits
//! the database itself.

use std::io::Write;
use std::path::Path;
use std::time::Duration;

use anyhow::{anyhow, bail, Context};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio_tungstenite::tungstenite::client::IntoClientRequest;
use tokio_tungstenite::tungstenite::Message;

use super::record;
use crate::db::Db;
use crate::protocol::messages::{ClientMsg, ClientType};
use crate::protocol::PROTOCOL_VERSION;
use crate::services::phones;

/// What a revoke from here records (ADR-0146 §2).
pub const REASON: &str = "revoked from the server's shell";

const WAIT: Duration = Duration::from_secs(10);

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
	List,
	/// A device id, or a connection key's `SHA256:` fingerprint.
	Revoke(String),
}

/// A core holds the lock but cannot be reached (exit code 3).
#[derive(Debug, thiserror::Error)]
#[error("a core serves this data folder but cannot be reached: {0}")]
pub struct Unreachable(pub String);

/// Runs `cmd` and writes its result to `out`.
pub fn phones(data_dir: &Path, cmd: &Command, out: &mut dyn Write) -> anyhow::Result<()> {
	let dir = record::core_dir(data_dir)?;
	let devices = match record::lock(&dir)? {
		Some(_lock) => offline(data_dir, cmd)?,
		None => {
			let rec = record::read(&dir)?
				.ok_or_else(|| Unreachable("it has written no core.json yet".into()))?;
			tokio::runtime::Builder::new_current_thread()
				.enable_all()
				.build()?
				.block_on(online(rec, cmd))?
		}
	};
	match cmd {
		Command::List => {
			for d in devices.as_array().into_iter().flatten() {
				writeln!(out, "{}", line(d))?;
			}
		}
		Command::Revoke(_) => {
			for id in devices.as_array().into_iter().flatten().filter_map(Value::as_str) {
				writeln!(out, "revoked {id}")?;
			}
		}
	}
	Ok(())
}

/// For `list`, the devices; for `revoke`, the ids revoked. An unknown target
/// is an error; one already revoked revokes nothing.
fn offline(data_dir: &Path, cmd: &Command) -> anyhow::Result<Value> {
	let db = Db::open_existing(data_dir)?;
	let list = db.read(phones::list)?;
	match cmd {
		Command::List => Ok(serde_json::to_value(list)?),
		Command::Revoke(target) => {
			let targets = matching(&serde_json::to_value(&list)?, target)?;
			let now = chrono::Utc::now().timestamp();
			db.with(|c| {
				for id in &targets {
					phones::revoke(c, id, REASON, now)?;
				}
				Ok(())
			})?;
			Ok(json!(targets))
		}
	}
}

async fn online(rec: record::Record, cmd: &Command) -> anyhow::Result<Value> {
	let unreachable = |e: &dyn std::fmt::Display| Unreachable(e.to_string());
	let stream = tokio::time::timeout(WAIT, TcpStream::connect(("127.0.0.1", rec.port)))
		.await
		.map_err(|e| unreachable(&e))?
		.map_err(|e| unreachable(&e))?;
	let req = format!("ws://127.0.0.1:{}/", rec.port).into_client_request()?;
	let (mut ws, _) =
		tokio_tungstenite::client_async(req, stream).await.map_err(|e| unreachable(&e))?;
	let hello = ClientMsg::Hello {
		secret: rec.secret,
		client_id: format!("shell-{}", std::process::id()),
		client_type: ClientType::Cli,
		protocol_version: PROTOCOL_VERSION,
		app_version: env!("CARGO_PKG_VERSION").into(),
		capabilities: vec![],
	};
	ws.send(Message::Text(serde_json::to_string(&hello)?.into())).await?;
	let mut next_id = 0;
	let mut call = async |method: &str, params: Value| -> anyhow::Result<Value> {
		next_id += 1;
		let msg = ClientMsg::Request { request_id: next_id, method: method.into(), params };
		ws.send(Message::Text(serde_json::to_string(&msg)?.into())).await?;
		loop {
			let msg = tokio::time::timeout(WAIT, ws.next())
				.await
				.context("the core did not answer")?
				.ok_or_else(|| anyhow!("the core closed the connection"))??;
			let Message::Text(text) = msg else { continue };
			let mut v: Value = serde_json::from_str(&text)?;
			if v["requestId"] != next_id {
				continue;
			}
			if v["type"] == "rpc_error" {
				bail!("{method}: {}", v["error"]);
			}
			return Ok(v["result"].take());
		}
	};
	let list = call("phone.devices", Value::Null).await?;
	match cmd {
		Command::List => Ok(list),
		Command::Revoke(target) => {
			let targets = matching(&list, target)?;
			let mut revoked = vec![];
			for id in targets {
				call("phone.revoke", json!({ "deviceId": id })).await?;
				revoked.push(id);
			}
			Ok(json!(revoked))
		}
	}
}

/// The live devices `target` names, by id or by fingerprint.
fn matching(list: &Value, target: &str) -> anyhow::Result<Vec<String>> {
	let all: Vec<&Value> = list
		.as_array()
		.into_iter()
		.flatten()
		.filter(|d| d["id"] == target || d["fingerprint"] == target)
		.collect();
	if all.is_empty() {
		bail!("no phone has the id or fingerprint {target}");
	}
	Ok(all
		.into_iter()
		.filter(|d| d["revokedAt"].is_null())
		.filter_map(|d| d["id"].as_str().map(String::from))
		.collect())
}

/// `id name role fingerprint last-used live|revoked`, tab-separated.
fn line(d: &Value) -> String {
	let text = |k: &str| d[k].as_str().unwrap_or_default().to_string();
	let used = d["lastUsedAt"]
		.as_i64()
		.and_then(|s| chrono::DateTime::from_timestamp(s, 0))
		.map(|t| t.to_rfc3339())
		.unwrap_or_default();
	let state = if d["revokedAt"].is_null() { "live" } else { "revoked" };
	[text("id"), text("name"), text("role"), text("fingerprint"), used, state.into()].join("\t")
}

#[cfg(test)]
mod tests {
	use super::*;

	fn list() -> Value {
		json!([
			{"id":"a","name":"Pixel","role":"owner","fingerprint":"SHA256:x","lastUsedAt":0,"revokedAt":null},
			{"id":"b","name":"Old","role":"guest","fingerprint":"SHA256:x","lastUsedAt":60,"revokedAt":5},
			{"id":"c","name":"Tab","role":"owner","fingerprint":"SHA256:y","lastUsedAt":0,"revokedAt":null},
		])
	}

	#[test]
	fn a_target_is_an_id_or_a_fingerprint_and_only_live_phones_are_revoked() {
		assert_eq!(matching(&list(), "c").unwrap(), ["c"]);
		assert_eq!(matching(&list(), "SHA256:x").unwrap(), ["a"]);
		assert!(matching(&list(), "b").unwrap().is_empty());
		assert!(matching(&list(), "zz").is_err());
	}

	#[test]
	fn a_line_is_tab_separated_with_an_rfc3339_time() {
		let d = &list()[1];
		assert_eq!(line(d), "b\tOld\tguest\tSHA256:x\t1970-01-01T00:01:00+00:00\trevoked");
	}
}
