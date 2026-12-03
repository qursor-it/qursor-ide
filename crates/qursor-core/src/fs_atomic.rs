//! Files written whole or not at all, for the core's own state (`core.json`,
//! `suspended.json`).

use std::io::{self, Write};
use std::path::Path;

use serde::Serialize;

/// `value` as JSON in `dir/name`: a temp file beside it, renamed over it. The
/// temp file is created owner-only (0600 on Unix), and the rename keeps the mode.
pub fn write_json(dir: &Path, name: &str, value: &impl Serialize) -> io::Result<()> {
	let mut tmp = tempfile::NamedTempFile::new_in(dir)?;
	tmp.write_all(&serde_json::to_vec(value)?)?;
	tmp.as_file().sync_all()?;
	tmp.persist(dir.join(name)).map_err(|e| e.error)?;
	Ok(())
}
