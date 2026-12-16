//! Preserve historical session attribution (ADR-0164).
use crate::error::AppResult;
use rusqlite::{params, Connection};
pub fn adopted(conn: &Connection, provisional: &str, adopted: &str) -> AppResult<()> {
	conn.execute(
		"UPDATE OR REPLACE session_routines SET session_id = ?2 WHERE session_id = ?1",
		params![provisional, adopted],
	)?;
	conn.execute(
		"UPDATE routines SET last_session_id = ?2 WHERE last_session_id = ?1",
		params![provisional, adopted],
	)?;
	Ok(())
}
