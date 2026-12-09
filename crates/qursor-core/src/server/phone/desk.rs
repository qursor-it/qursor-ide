//! The desk's methods for paired phones (F52, ADR-0139 §2, §7): list, revoke,
//! scopes, cap, audit. A change of scopes or cap closes the phones it touches,
//! so each signs in again under the new ones.

use serde::Deserialize;
use serde_json::{json, Value};

use super::super::{blocking, parse, Shared};
use crate::error::{AppError, AppResult};
use crate::services::phones;
use locus_wire::scopes::Scopes;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RevokeParams {
	device_id: Option<String>,
	/// "Revoke everywhere" knows a key, not this host's ids (ADR-0139 §7).
	fingerprint: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ScopesParams {
	device_id: String,
	scopes: Scopes,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapParams {
	cap: Scopes,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AuditParams {
	device_id: Option<String>,
	before: Option<i64>,
	limit: Option<u32>,
}

impl Shared {
	pub(super) async fn phone_devices(&self) -> AppResult<Value> {
		let db = self.core.db.clone();
		let devices = blocking(move || db.read(phones::list)).await?;
		super::super::to_value(devices)
	}

	/// Idempotent; closes the device's live connections. Returns the ids revoked.
	pub(super) async fn phone_revoke(&self, desk: bool, params: Value) -> AppResult<Value> {
		let p: RevokeParams = parse(params)?;
		let shell = crate::server::shell::REASON;
		let (one, every) =
			if desk { ("revoked at the desk", "revoked everywhere") } else { (shell, shell) };
		let db = self.core.db.clone();
		let now = chrono::Utc::now().timestamp();
		let ids = blocking(move || {
			db.with(|c| match (p.device_id, p.fingerprint) {
				(Some(id), None) => {
					phones::revoke(c, &id, one, now)?;
					Ok(vec![id])
				}
				(None, Some(fp)) => phones::revoke_fingerprint(c, &fp, every, now),
				_ => Err(AppError::InvalidInput("give deviceId or fingerprint".into())),
			})
		})
		.await?;
		for id in &ids {
			self.phone.kick(Some(id));
		}
		Ok(json!({ "revoked": ids }))
	}

	pub(super) async fn phone_set_scopes(&self, params: Value) -> AppResult<Value> {
		let p: ScopesParams = parse(params)?;
		let db = self.core.db.clone();
		let id = p.device_id.clone();
		blocking(move || db.with(|c| phones::set_scopes(c, &id, p.scopes))).await?;
		self.phone.kick(Some(&p.device_id));
		Ok(Value::Null)
	}

	/// The host's cap (ADR-0139 §2): the desk sets it, because only the desk
	/// knows a server is production-coloured. Every phone signs in again.
	pub(super) async fn phone_set_cap(&self, params: Value) -> AppResult<Value> {
		let p: CapParams = parse(params)?;
		let db = self.core.db.clone();
		blocking(move || db.with(|c| phones::set_cap(c, p.cap))).await?;
		self.phone.kick(None);
		Ok(Value::Null)
	}

	pub(super) async fn phone_audit(&self, params: Value) -> AppResult<Value> {
		let p: AuditParams = parse(params)?;
		let db = self.core.db.clone();
		let rows = blocking(move || {
			db.read(|c| {
				phones::audit_list(c, p.device_id.as_deref(), p.before, p.limit.unwrap_or(100))
			})
		})
		.await?;
		super::super::to_value(rows)
	}
}
