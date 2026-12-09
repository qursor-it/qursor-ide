//! Phones paired to this host (F52, ADR-0139, ADR-0140): their rows, the
//! host's cap and listener choice, and the append-only audit. Public keys only.

use base64::engine::general_purpose::STANDARD_NO_PAD as B64;
use base64::Engine;
use locus_wire::scopes::{Scope, Scopes};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::error::{AppError, AppResult};

const DAY: i64 = 86_400;
/// ADR-0139 §7: a device that can type expires sooner.
const IDLE_WITH_INPUT: i64 = 14 * DAY;
const IDLE_WITHOUT_INPUT: i64 = 30 * DAY;
/// `last_used_at` is written at most this often.
const TOUCH_EVERY: i64 = 60;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Role {
	Owner,
	Teammate,
}

impl Role {
	fn column(self) -> &'static str {
		match self {
			Role::Owner => "owner",
			Role::Teammate => "teammate",
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Device {
	pub id: String,
	pub name: String,
	pub role: Role,
	pub scopes: Scopes,
	#[serde(skip)]
	pub conn_key: Vec<u8>,
	#[serde(skip)]
	pub use_key: Vec<u8>,
	/// Of the connection key, as the desk shows it at Allow.
	pub fingerprint: String,
	pub paired_at: i64,
	pub last_used_at: i64,
	pub revoked_at: Option<i64>,
	pub revoked_reason: Option<String>,
}

pub struct NewDevice<'a> {
	pub name: &'a str,
	pub role: Role,
	pub scopes: Scopes,
	pub conn_key: &'a [u8],
	pub use_key: &'a [u8],
}

/// `SHA256:<base64>` of a public key, as `ssh-keygen -l` writes one.
pub fn fingerprint(key: &[u8]) -> String {
	format!("SHA256:{}", B64.encode(Sha256::digest(key)))
}

fn from_row(r: &Row) -> rusqlite::Result<Device> {
	let role: String = r.get("role")?;
	let scopes: String = r.get("scopes")?;
	let conn_key: Vec<u8> = r.get("conn_key")?;
	Ok(Device {
		id: r.get("id")?,
		name: r.get("name")?,
		role: if role == "owner" { Role::Owner } else { Role::Teammate },
		// A row this code wrote always parses; anything else grants nothing.
		scopes: serde_json::from_str(&scopes).unwrap_or(Scopes::NONE),
		fingerprint: fingerprint(&conn_key),
		conn_key,
		use_key: r.get("use_key")?,
		paired_at: r.get("paired_at")?,
		last_used_at: r.get("last_used_at")?,
		revoked_at: r.get("revoked_at")?,
		revoked_reason: r.get("revoked_reason")?,
	})
}

fn scopes_json(s: Scopes) -> String {
	serde_json::to_string(&s).unwrap_or_else(|_| "[]".into())
}

pub fn insert(conn: &Connection, d: &NewDevice, now: i64) -> AppResult<Device> {
	let id = uuid::Uuid::new_v4().to_string();
	conn.execute(
		"INSERT INTO phone_devices (id, name, role, scopes, conn_key, use_key, paired_at, last_used_at)
		 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
		params![id, d.name, d.role.column(), scopes_json(d.scopes), d.conn_key, d.use_key, now],
	)?;
	get(conn, &id)?.ok_or_else(|| AppError::NotFound(format!("device {id}")))
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Option<Device>> {
	Ok(conn.query_row("SELECT * FROM phone_devices WHERE id = ?1", [id], from_row).optional()?)
}

/// Every device, revoked ones included, newest first.
pub fn list(conn: &Connection) -> AppResult<Vec<Device>> {
	let mut stmt = conn.prepare("SELECT * FROM phone_devices ORDER BY paired_at DESC, id")?;
	let rows = stmt.query_map([], from_row)?.collect::<rusqlite::Result<_>>()?;
	Ok(rows)
}

/// Why a device may not connect.
#[derive(Debug, PartialEq, Eq)]
pub enum Refusal {
	Unknown,
	Revoked,
	Expired,
}

/// The device, if it may connect now. A device idle past its expiry is revoked
/// here, with the reason `expired`. Use is recorded at most once a minute.
/// Run it inside one `Db::with`, so a revoke cannot fall between the checks.
pub fn admit(conn: &Connection, id: &str, now: i64) -> AppResult<Result<Device, Refusal>> {
	let Some(mut d) = get(conn, id)? else {
		return Ok(Err(Refusal::Unknown));
	};
	if d.revoked_at.is_some() {
		return Ok(Err(Refusal::Revoked));
	}
	let idle = if d.scopes.has(Scope::Input) { IDLE_WITH_INPUT } else { IDLE_WITHOUT_INPUT };
	if now - d.last_used_at > idle {
		revoke(conn, id, "expired", now)?;
		return Ok(Err(Refusal::Expired));
	}
	if now - d.last_used_at >= TOUCH_EVERY {
		if !touch(conn, id, now)? {
			return Ok(Err(Refusal::Revoked));
		}
		d.last_used_at = now;
	}
	Ok(Ok(d))
}

/// Records use, at most once a minute; false when the device is revoked.
fn touch(conn: &Connection, id: &str, now: i64) -> AppResult<bool> {
	conn.execute(
		"UPDATE phone_devices SET last_used_at = ?2
		 WHERE id = ?1 AND revoked_at IS NULL AND last_used_at <= ?2 - ?3",
		params![id, now, TOUCH_EVERY],
	)?;
	let live: Option<i64> = conn
		.query_row("SELECT 1 FROM phone_devices WHERE id = ?1 AND revoked_at IS NULL", [id], |r| {
			r.get(0)
		})
		.optional()?;
	Ok(live.is_some())
}

/// Idempotent: a device already revoked keeps its first reason. True when this
/// call revoked it.
pub fn revoke(conn: &Connection, id: &str, reason: &str, now: i64) -> AppResult<bool> {
	let n = conn.execute(
		"UPDATE phone_devices SET revoked_at = ?2, revoked_reason = ?3 WHERE id = ?1 AND revoked_at IS NULL",
		params![id, now, reason],
	)?;
	Ok(n > 0)
}

/// Revokes every live device whose connection key has this fingerprint: the
/// hook for "Revoke everywhere" (ADR-0139 §7), which knows a key, not this
/// host's ids. Returns the ids revoked.
pub fn revoke_fingerprint(
	conn: &Connection,
	fp: &str,
	reason: &str,
	now: i64,
) -> AppResult<Vec<String>> {
	let ids: Vec<String> = list(conn)?
		.into_iter()
		.filter(|d| d.revoked_at.is_none() && d.fingerprint == fp)
		.map(|d| d.id)
		.collect();
	for id in &ids {
		revoke(conn, id, reason, now)?;
	}
	Ok(ids)
}

pub fn set_scopes(conn: &Connection, id: &str, scopes: Scopes) -> AppResult<()> {
	let n = conn.execute(
		"UPDATE phone_devices SET scopes = ?2 WHERE id = ?1",
		params![id, scopes_json(scopes)],
	)?;
	if n == 0 {
		return Err(AppError::NotFound(format!("device {id}")));
	}
	Ok(())
}

/// The host's cap (ADR-0139 §2). Unset: no cap. The desk sets it, because only
/// the desk knows a server is production-coloured.
pub fn cap(conn: &Connection) -> AppResult<Scopes> {
	let cap: Option<Option<String>> =
		conn.query_row("SELECT cap FROM phone_host WHERE id = 1", [], |r| r.get(0)).optional()?;
	Ok(match cap.flatten() {
		Some(c) => serde_json::from_str(&c).unwrap_or_else(|error| {
			tracing::warn!(%error, "the phone cap is damaged; phones may do nothing");
			Scopes::NONE
		}),
		None => Scopes::full_control(),
	})
}

pub fn set_cap(conn: &Connection, cap: Scopes) -> AppResult<()> {
	conn.execute(
		"INSERT INTO phone_host (id, cap) VALUES (1, ?1) ON CONFLICT(id) DO UPDATE SET cap = excluded.cap",
		[scopes_json(cap)],
	)?;
	Ok(())
}

/// What a device may do now: its scopes under the cap.
pub fn effective(conn: &Connection, d: &Device) -> AppResult<Scopes> {
	Ok(d.scopes.capped(cap(conn)?))
}

/// Where the human chose to open the listener, if they did.
pub fn listen_choice(conn: &Connection) -> AppResult<Option<(String, u16)>> {
	let row: Option<(Option<String>, Option<u16>)> = conn
		.query_row("SELECT bind, port FROM phone_host WHERE id = 1", [], |r| {
			Ok((r.get(0)?, r.get(1)?))
		})
		.optional()?;
	Ok(match row {
		Some((Some(bind), Some(port))) => Some((bind, port)),
		_ => None,
	})
}

pub fn set_listen_choice(conn: &Connection, choice: Option<(&str, u16)>) -> AppResult<()> {
	let (bind, port) = choice.map_or((None, None), |(b, p)| (Some(b), Some(p)));
	conn.execute(
		"INSERT INTO phone_host (id, bind, port) VALUES (1, ?1, ?2)
		 ON CONFLICT(id) DO UPDATE SET bind = excluded.bind, port = excluded.port",
		params![bind, port],
	)?;
	Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditRow {
	pub id: i64,
	pub at: i64,
	pub device_id: String,
	pub method: String,
	pub result: String,
}

/// One row: a method name and its result, never a payload (ADR-0139 §7). It
/// also records use, so idle expiry counts from the last request, not the last
/// connection.
pub fn audit(
	conn: &Connection,
	device_id: &str,
	method: &str,
	result: &str,
	now: i64,
) -> AppResult<()> {
	conn.execute(
		"INSERT INTO phone_audit (at, device_id, method, result) VALUES (?1, ?2, ?3, ?4)",
		params![now, device_id, method, result],
	)?;
	touch(conn, device_id, now)?;
	Ok(())
}

/// Newest first, before the row id `before` when given, at most 500.
pub fn audit_list(
	conn: &Connection,
	device_id: Option<&str>,
	before: Option<i64>,
	limit: u32,
) -> AppResult<Vec<AuditRow>> {
	let mut stmt = conn.prepare(
		"SELECT id, at, device_id, method, result FROM phone_audit
		 WHERE (?1 IS NULL OR device_id = ?1) AND (?2 IS NULL OR id < ?2)
		 ORDER BY id DESC LIMIT ?3",
	)?;
	let rows = stmt
		.query_map(params![device_id, before, limit.min(500)], |r| {
			Ok(AuditRow {
				id: r.get(0)?,
				at: r.get(1)?,
				device_id: r.get(2)?,
				method: r.get(3)?,
				result: r.get(4)?,
			})
		})?
		.collect::<rusqlite::Result<_>>()?;
	Ok(rows)
}

#[cfg(test)]
mod tests {
	use super::*;
	use crate::db::Db;

	fn db() -> (tempfile::TempDir, Db) {
		let dir = tempfile::tempdir().unwrap();
		let db = Db::open(dir.path()).unwrap();
		(dir, db)
	}

	fn add(conn: &Connection, scopes: Scopes, key: u8, now: i64) -> Device {
		insert(
			conn,
			&NewDevice {
				name: "Pixel",
				role: Role::Owner,
				scopes,
				conn_key: &[key; 65],
				use_key: &[9; 65],
			},
			now,
		)
		.unwrap()
	}

	#[test]
	fn audit_rows_cannot_be_updated_or_deleted() {
		let (_d, db) = db();
		db.with(|c| {
			audit(c, "d1", "terminal.list", "ok", 1)?;
			assert!(c.execute("UPDATE phone_audit SET result = 'x'", []).is_err());
			assert!(c.execute("DELETE FROM phone_audit", []).is_err());
			assert!(c.execute("INSERT OR REPLACE INTO phone_audit (id, at, device_id, method, result) VALUES (1, 2, 'd1', 'x', 'x')", []).is_err());
			assert!(c.execute("REPLACE INTO phone_audit (id, at, device_id, method, result) VALUES (1, 2, 'd1', 'x', 'x')", []).is_err());
			let rows = audit_list(c, Some("d1"), None, 10)?;
			assert_eq!(rows.len(), 1);
			assert_eq!(rows[0].result, "ok");
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn idle_expiry_is_14_days_with_input_30_without() {
		let (_d, db) = db();
		db.with(|c| {
			let typer = add(c, Scopes::full_control(), 1, 0);
			let watcher = add(c, Scopes::watch_and_answer(), 2, 0);
			let day15 = 15 * DAY;
			assert_eq!(admit(c, &typer.id, day15)?, Err(Refusal::Expired));
			assert_eq!(admit(c, &typer.id, day15)?, Err(Refusal::Revoked));
			assert_eq!(get(c, &typer.id)?.unwrap().revoked_reason.as_deref(), Some("expired"));
			let w = admit(c, &watcher.id, day15)?.unwrap();
			assert_eq!(w.last_used_at, day15);
			assert!(admit(c, &watcher.id, day15 + 29 * DAY)?.is_ok());
			assert_eq!(admit(c, "nope", 0)?, Err(Refusal::Unknown));
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn a_request_counts_as_use_and_a_revoked_device_is_not_touched() {
		let (_d, db) = db();
		db.with(|c| {
			let d = add(c, Scopes::full_control(), 1, 0);
			audit(c, &d.id, "device.self", "ok", 10 * DAY)?;
			assert_eq!(get(c, &d.id)?.unwrap().last_used_at, 10 * DAY);
			assert!(admit(c, &d.id, 20 * DAY)?.is_ok(), "idle counts from the last request");
			revoke(c, &d.id, "desk", 21 * DAY)?;
			audit(c, &d.id, "device.self", "ok", 22 * DAY)?;
			assert_eq!(get(c, &d.id)?.unwrap().last_used_at, 20 * DAY);
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn effective_scopes_are_the_device_and_the_cap() {
		let (_d, db) = db();
		db.with(|c| {
			let d = add(c, Scopes::full_control(), 1, 0);
			assert_eq!(effective(c, &d)?, Scopes::full_control());
			set_cap(c, Scopes::of(&[Scope::Read, Scope::Answer]))?;
			assert_eq!(effective(c, &d)?.list(), vec![Scope::Read, Scope::Answer]);
			set_listen_choice(c, Some(("100.64.0.7", 6768)))?;
			assert_eq!(
				cap(c)?.list(),
				vec![Scope::Read, Scope::Answer],
				"setting the listener keeps the cap"
			);
			assert_eq!(listen_choice(c)?, Some(("100.64.0.7".into(), 6768)));
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn revoke_by_fingerprint_hits_every_live_row_of_that_key() {
		let (_d, db) = db();
		db.with(|c| {
			let a = add(c, Scopes::full_control(), 1, 0);
			let b = add(c, Scopes::full_control(), 1, 1);
			let other = add(c, Scopes::full_control(), 2, 0);
			let mut got = revoke_fingerprint(c, &a.fingerprint, "everywhere", 5)?;
			got.sort();
			let mut want = vec![a.id.clone(), b.id.clone()];
			want.sort();
			assert_eq!(got, want);
			assert!(get(c, &other.id)?.unwrap().revoked_at.is_none());
			assert!(!revoke(c, &a.id, "again", 6)?, "revoke is idempotent");
			assert_eq!(get(c, &a.id)?.unwrap().revoked_reason.as_deref(), Some("everywhere"));
			Ok(())
		})
		.unwrap();
	}

	#[test]
	fn a_device_serialises_without_its_keys() {
		let (_d, db) = db();
		let d = db.with(|c| Ok(add(c, Scopes::watch_and_answer(), 1, 0))).unwrap();
		let v = serde_json::to_value(&d).unwrap();
		assert!(v.get("connKey").is_none() && v.get("useKey").is_none());
		assert_eq!(v["scopes"], serde_json::json!(["read", "answer", "device-self"]));
		assert!(v["fingerprint"].as_str().unwrap().starts_with("SHA256:"));
	}
}
