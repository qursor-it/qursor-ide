use std::path::PathBuf;
use std::process::ExitCode;
use std::time::Duration;

use anyhow::{anyhow, Context, Result};
use migrate_to_locus::{run, Config, OsKeychain, OsProcesses, DEFAULT_FROM_ID, DEFAULT_TO_ID};

const USAGE: &str = "usage: migrate-to-locus [--dry-run] [--from-id ID] [--to-id ID] [--log PATH] \
[--appdata DIR] [--localappdata DIR] [--wait-secs N]";

fn parse() -> Result<Config> {
	let (mut dry_run, mut from_id, mut to_id) =
		(false, DEFAULT_FROM_ID.to_string(), DEFAULT_TO_ID.to_string());
	let (mut appdata, mut localappdata, mut log) = (None, None, None);
	let mut wait = 30;
	let mut args = std::env::args().skip(1);
	while let Some(flag) = args.next() {
		let mut value = || args.next().ok_or_else(|| anyhow!("{flag} needs a value\n{USAGE}"));
		match flag.as_str() {
			"--dry-run" => dry_run = true,
			"--from-id" => from_id = value()?,
			"--to-id" => to_id = value()?,
			"--log" => log = Some(PathBuf::from(value()?)),
			"--appdata" => appdata = Some(PathBuf::from(value()?)),
			"--localappdata" => localappdata = Some(PathBuf::from(value()?)),
			"--wait-secs" => wait = value()?.parse().context("--wait-secs is a number")?,
			other => return Err(anyhow!("unknown argument {other}\n{USAGE}")),
		}
	}
	if from_id == to_id {
		return Err(anyhow!("--from-id and --to-id are the same\n{USAGE}"));
	}
	let env = |name: &str| std::env::var_os(name).map(PathBuf::from);
	let appdata = appdata.or_else(|| env("APPDATA")).context("APPDATA is not set")?;
	let localappdata =
		localappdata.or_else(|| env("LOCALAPPDATA")).context("LOCALAPPDATA is not set")?;
	// Only the released install has an install folder; a dev or QA run has none.
	let install_dir = (from_id == DEFAULT_FROM_ID).then(|| localappdata.join("qursor-ide"));
	let log = log.unwrap_or_else(|| localappdata.join(&to_id).join("migrate-to-locus.log"));
	Ok(Config {
		appdata,
		localappdata,
		from_id,
		to_id,
		install_dir,
		dry_run,
		wait: Duration::from_secs(wait),
		log,
	})
}

fn main() -> ExitCode {
	let cfg = match parse() {
		Ok(c) => c,
		Err(e) => {
			eprintln!("{e:#}");
			return ExitCode::from(2);
		}
	};
	let procs = OsProcesses { install_dir: cfg.install_dir.clone() };
	match run(&cfg, &OsKeychain, &procs) {
		Ok(outcome) => ExitCode::from(outcome.code() as u8),
		Err(e) => {
			eprintln!("migrate-to-locus failed: {e:#} (log: {})", cfg.log.display());
			ExitCode::from(1)
		}
	}
}
