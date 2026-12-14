//! Signed confirmations (ADR-0139 §6, ADR-0148): a phone ends a session, kills
//! a shell or says Run to an agent's command only with its per-use key's
//! signature over a summary the host wrote. `confirm.prepare` stores the call
//! and returns the summary with a nonce; `confirm.run` checks the signature and
//! runs the stored call, so what runs is exactly what was summarised.

use std::sync::Arc;
use std::time::Instant;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use locus_wire::proof::{self, Purpose};
use locus_wire::scopes::Scope;
use serde::Deserialize;
use serde_json::{json, Value};

use super::{lease, Session};
use crate::error::{AppError, AppResult};
use crate::server::client::Client;
use crate::server::{parse, Shared};
use crate::services::terminal::TerminalKind;

/// The calls a phone makes only through a confirmation, and the scope each
/// needs. `terminal.kill` is not in the plain table at all.
pub(super) const CONFIRMED: &[(&str, Scope)] =
	&[("terminal.kill", Scope::Lifecycle), ("agentTerminal.answer", Scope::Answer)];

/// What a phone signs is shown whole; past this, it is answered at the desk.
const MAX_SUMMARY: usize = 4096;

pub(super) fn scope_of(method: &str) -> Option<Scope> {
	CONFIRMED.iter().find(|(m, _)| *m == method).map(|(_, s)| *s)
}

/// The call waiting for its signature: one per connection, for 60 s.
pub(crate) struct Pending {
	nonce: [u8; 32],
	summary: String,
	method: &'static str,
	params: Value,
	at: Instant,
}

#[derive(Deserialize)]
struct Prepare {
	method: String,
	#[serde(default)]
	params: Value,
}

#[derive(Deserialize)]
struct Run {
	nonce: String,
	sig: String,
}

/// Control characters and the bidi controls that reorder what is shown.
fn hidden(c: char) -> bool {
	c.is_control()
		|| matches!(c, '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}' | '\u{061c}')
}

#[derive(Deserialize)]
struct Kill {
	id: String,
}

#[derive(Deserialize)]
struct Answer {
	id: String,
	run: bool,
	#[serde(default)]
	command: Option<String>,
}

impl Shared {
	/// `confirm.prepare {method, params}` → `{nonce, summary}`.
	/// Audited as the desk would read it: `denied:unknown`, `denied:scope`.
	pub(super) fn confirm_prepare(
		&self,
		session: &Session,
		params: Value,
	) -> (AppResult<Value>, Option<String>) {
		let Prepare { method, params } = match parse(params) {
			Ok(p) => p,
			Err(e) => return (Err(e), None),
		};
		let Some((method, scope)) = CONFIRMED.iter().find(|(m, _)| *m == method).copied() else {
			let e = AppError::NotFound(format!("no confirmation for {}", super::short(&method)));
			return (Err(e), Some("denied:unknown".into()));
		};
		if !session.scopes().has(scope) {
			let e = AppError::Unauthenticated(format!("this phone may not {method}"));
			return (Err(e), Some("denied:scope".into()));
		}
		(self.summarise(session, method, params), None)
	}

	fn summarise(
		&self,
		session: &Session,
		method: &'static str,
		params: Value,
	) -> AppResult<Value> {
		let (summary, params) = match method {
			"terminal.kill" => {
				let Kill { id } = parse(params)?;
				let t = self
					.core
					.terminals
					.list()
					.into_iter()
					.find(|t| t.id == id)
					.ok_or_else(|| AppError::NotFound(format!("terminal {id}")))?;
				// The id tells two terminals in one folder apart.
				let short_id: String = id.chars().take(8).collect();
				let summary = match t.kind {
					TerminalKind::Agent => format!(
						"End the {} session in {} (terminal {short_id})",
						t.agent.as_deref().unwrap_or("agent"),
						t.cwd
					),
					_ => format!("Kill the shell in {} (terminal {short_id})", t.cwd),
				};
				(summary, json!({ "id": id }))
			}
			_ => {
				let Answer { id, run, command } = parse(params)?;
				if !run {
					return Err(AppError::InvalidInput("a No needs no confirmation".into()));
				}
				if command.is_some_and(|c| !c.trim().is_empty()) {
					return Err(AppError::InvalidInput("edit the command at the desk".into()));
				}
				let c =
					self.core.confirmations.pending().into_iter().find(|c| c.id == id).ok_or_else(
						|| AppError::NotFound("that confirmation is no longer waiting".into()),
					)?;
				let place = if c.production {
					format!("{} (production)", c.server_name)
				} else {
					c.server_name
				};
				let verb = if c.keys { "Press keys on" } else { "Run on" };
				(format!("{verb} {place}: {}", c.command), json!({ "id": id, "run": true }))
			}
		};
		// What is signed must read as what runs: no line breaks, escapes or
		// bidi overrides to hide part of it (ADR-0148 §1).
		if summary.chars().any(hidden) {
			return Err(AppError::InvalidInput(
				"this has characters a phone cannot show faithfully; answer at the desk".into(),
			));
		}
		if summary.len() > MAX_SUMMARY {
			return Err(AppError::InvalidInput(
				"too long to confirm here; answer at the desk".into(),
			));
		}
		let mut nonce = [0u8; 32];
		getrandom::fill(&mut nonce).map_err(|e| AppError::Io(e.to_string()))?;
		let reply = json!({ "nonce": B64.encode(nonce), "summary": summary });
		*session.confirm.lock() =
			Some(Pending { nonce, summary, method, params, at: Instant::now() });
		Ok(reply)
	}

	/// `confirm.run {nonce, sig}`: the stored call, once its signature verifies.
	/// A nonce that is not the one waiting leaves it waiting (another dialog
	/// replaced this one); any other failure spends it. The audit row names the
	/// call: `ok:terminal.kill`, `denied:signature:terminal.kill`.
	pub(super) async fn confirm_run(
		self: &Arc<Self>,
		client: &Arc<Client>,
		session: &Session,
		params: Value,
	) -> (AppResult<Value>, Option<String>) {
		let mut denied = None;
		let checked = (|| {
			let Run { nonce, sig } = parse(params)?;
			let mut slot = session.confirm.lock();
			let Some(waiting) = slot.as_ref() else {
				return Err(AppError::InvalidInput("prepare the confirmation first".into()));
			};
			if B64.encode(waiting.nonce) != nonce {
				return Err(AppError::Conflict(
					"another confirmation replaced this one; ask again".into(),
				));
			}
			let Some(p) = slot.take() else {
				return Err(AppError::InvalidInput("prepare the confirmation first".into()));
			};
			drop(slot);
			if p.at.elapsed() >= lease::CHALLENGE {
				return Err(AppError::InvalidInput("the confirmation expired; ask again".into()));
			}
			let Some(ident) = session.ident.get() else {
				return Err(AppError::Unauthenticated("not signed in".into()));
			};
			let sig = B64.decode(sig).unwrap_or_default();
			let parts: [&[u8]; 2] = [&p.nonce, p.summary.as_bytes()];
			if !proof::verify(&ident.use_key, Purpose::Confirm, &ident.hash, &parts, &sig) {
				denied = Some(format!("denied:signature:{}", p.method));
				return Err(AppError::Unauthenticated("the confirmation does not verify".into()));
			}
			// The scopes may have narrowed since the prepare; a kick ends this
			// connection, and nothing it confirmed runs after.
			let scope = scope_of(p.method).unwrap_or(Scope::Lifecycle);
			if *session.kick.borrow() || !session.scopes().has(scope) {
				return Err(AppError::Unauthenticated("this phone signs in again".into()));
			}
			Ok(p)
		})();
		let p = match checked {
			Ok(p) => p,
			Err(e) => return (Err(e), denied),
		};
		let result = self.rpc(client, p.method, p.params).await;
		let outcome = match &result {
			Ok(_) => format!("ok:{}", p.method),
			Err(e) => format!(
				"error:{}:{}",
				serde_json::to_value(e)
					.ok()
					.and_then(|v| v["kind"].as_str().map(String::from))
					.unwrap_or_default(),
				p.method
			),
		};
		(result, Some(outcome))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn only_kill_and_answer_are_confirmed_and_kill_is_not_a_plain_call() {
		assert_eq!(scope_of("terminal.kill"), Some(Scope::Lifecycle));
		assert_eq!(scope_of("agentTerminal.answer"), Some(Scope::Answer));
		assert_eq!(scope_of("vault.unlock"), None);
		assert_eq!(super::super::dispatch::scope_of("terminal.kill"), None);
	}

	#[test]
	fn line_breaks_escapes_and_bidi_overrides_are_hidden_text() {
		for c in ['\n', '\r', '\u{1b}', '\u{202e}', '\u{2067}', '\u{200f}'] {
			assert!(hidden(c), "{c:?}");
		}
		assert!(!"Run on db: ls -la | grep é".chars().any(hidden));
	}
}
