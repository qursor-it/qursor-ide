//! F34. Dedicated quota command only. An older agy must never receive "usage"
//! as a model prompt. See docs/research/antigravity-usage.md.
use std::path::PathBuf;

/// Official CLI install locations also work when Explorer still has an old PATH.
pub fn binary() -> Option<PathBuf> {
	#[cfg(windows)]
	let (name, fallback) = ("agy.exe", dirs::data_local_dir().map(|p| p.join("agy/bin/agy.exe")));
	#[cfg(not(windows))]
	let (name, fallback) = ("agy", dirs::home_dir().map(|p| p.join(".local/bin/agy")));
	crate::services::agent_cli::find_binary_on_path(name)
		.filter(|path| path.is_absolute())
		.or_else(|| fallback.filter(|path| path.is_file()))
}

/// Blocking preflight for account-backed sessions. The CLI's usage subcommand
/// is unavailable in Gemini API key mode (docs/research/antigravity-usage.md).
pub fn verify_subscription(binary: &std::path::Path) -> anyhow::Result<()> {
	let reading = quota::read(binary).ok_or_else(|| {
		anyhow::anyhow!(
			"Could not verify an Antigravity account quota. Sign in with agy 1.5.22 or later, then check agy usage --json."
		)
	})?;
	let summary = reading.summary(super::now_ms());
	if [summary.five_hour, summary.weekly].iter().flatten().any(|w| w.used_percent >= 100.0) {
		anyhow::bail!(
			"An Antigravity quota has been exhausted. Check agy usage before continuing."
		);
	}
	Ok(())
}

pub(super) mod quota {
	use std::io::Read;
	use std::path::Path;
	use std::process::{Command, Stdio};
	use std::sync::mpsc;
	use std::time::{Duration, Instant};

	use serde_json::Value;

	use crate::models::{ProviderUsage, UsageSource, UsageWindow};
	use crate::services::usage::child_guard::KillOnDrop;

	const MAX_BYTES: u64 = 512 * 1024;

	#[derive(Default)]
	pub(crate) struct Reading {
		five_hour: Vec<UsageWindow>,
		weekly: Vec<UsageWindow>,
		updated_at: i64,
	}

	impl Reading {
		pub(crate) fn summary(&self, now: i64) -> ProviderUsage {
			let highest = |windows: &[UsageWindow]| {
				windows
					.iter()
					.cloned()
					.map(|mut w| {
						if w.resets_at.is_some_and(|t| t <= now) {
							w.used_percent = 0.0;
							w.resets_at = None;
						}
						w
					})
					.max_by(|a, b| a.used_percent.total_cmp(&b.used_percent))
			};
			ProviderUsage {
				agent: "antigravity".into(),
				profile_id: "antigravity:cli".into(),
				profile_name: "CLI account".into(),
				is_default: true,
				five_hour: highest(&self.five_hour),
				weekly: highest(&self.weekly),
				per_model: Vec::new(),
				source: UsageSource::AntigravityCli,
				updated_at: self.updated_at,
			}
		}
	}

	fn parse(bytes: &[u8], now: i64) -> Option<Reading> {
		let response: Value = serde_json::from_slice(bytes).ok()?;
		if response["status"] != "SUCCESS" || response["command"]["name"] != "usage" {
			return None;
		}
		let mut result = Reading { updated_at: now, ..Reading::default() };
		let groups = response.pointer("/command/data/groups")?.as_array()?;
		for bucket in groups.iter().filter_map(|g| g["buckets"].as_array()).flatten() {
			let Some(remaining) =
				bucket["remaining_fraction"].as_f64().filter(|v| (0.0..=1.0).contains(v))
			else {
				continue;
			};
			let windows = match bucket["window"].as_str() {
				Some("5h") => &mut result.five_hour,
				Some("weekly") => &mut result.weekly,
				_ => continue,
			};
			let resets_at = bucket["reset_time"]
				.as_str()
				.and_then(|ts| chrono::DateTime::parse_from_rfc3339(ts).ok())
				.map(|ts| ts.timestamp_millis());
			windows.push(UsageWindow { used_percent: 100.0 - remaining * 100.0, resets_at });
		}
		(!result.five_hour.is_empty() || !result.weekly.is_empty()).then_some(result)
	}

	fn supported(bytes: &[u8]) -> bool {
		let Ok(version) = std::str::from_utf8(bytes) else { return false };
		version
			.split_whitespace()
			.find_map(|s| {
				let mut parts = s.trim_start_matches('v').split('.');
				let major = parts.next()?.parse::<u32>().ok()?;
				let minor = parts.next()?.parse::<u32>().ok()?;
				let patch = parts.next()?.parse::<u32>().ok()?;
				parts.next().is_none().then_some((major, minor, patch))
			})
			.is_some_and(|v| v >= (1, 5, 22))
	}

	fn run(bin: &Path, args: &[&str], timeout: Duration) -> Option<Vec<u8>> {
		let mut cmd = Command::new(bin);
		cmd.args(args).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
		crate::services::child_env::changes_for_current_env().apply_to_command(&mut cmd);
		cmd.env_remove("GEMINI_API_KEY").env_remove("GOOGLE_API_KEY");
		cmd.current_dir(dirs::home_dir()?);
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
		let mut child = KillOnDrop::new(cmd.spawn().ok()?);
		let stdout = child.child.stdout.take()?;
		let deadline = Instant::now() + timeout;
		let (tx, rx) = mpsc::sync_channel(1);
		std::thread::Builder::new()
			.name("agy-usage-read".into())
			.spawn(move || {
				let mut bytes = Vec::new();
				if stdout.take(MAX_BYTES + 1).read_to_end(&mut bytes).is_ok()
					&& bytes.len() as u64 <= MAX_BYTES
				{
					let _ = tx.send(bytes);
				}
			})
			.ok()?;
		let bytes = rx.recv_timeout(timeout).ok()?;
		while Instant::now() < deadline {
			if let Some(status) = child.child.try_wait().ok()? {
				return status.success().then_some(bytes);
			}
			std::thread::sleep(Duration::from_millis(10));
		}
		None
	}

	pub(crate) fn read(bin: &Path) -> Option<Reading> {
		if !supported(&run(bin, &["--version"], Duration::from_secs(5))?) {
			return None;
		}
		let bytes = run(bin, &["usage", "--json"], Duration::from_secs(15))?;
		parse(&bytes, crate::services::usage::now_ms())
	}

	#[cfg(test)]
	mod tests {
		use super::*;

		#[test]
		fn requires_the_dedicated_subcommand() {
			assert!(!supported(b"1.5.21"));
			assert!(!supported(b"unknown"));
			assert!(supported(b"1.5.22\r\n"));
			assert!(supported(b"Antigravity CLI v1.6.1"));
		}

		#[test]
		fn parses_shared_groups_and_reselects_when_a_limit_resets() {
			let bytes=br#"{"status":"SUCCESS","command":{"name":"usage","data":{"groups":[
				{"buckets":[{"window":"5h","remaining_fraction":0.10,"reset_time":"2026-01-01T00:00:00Z"},{"window":"weekly","remaining_fraction":0.95}]},
				{"buckets":[{"window":"5h","remaining_fraction":0.50},{"window":"weekly","remaining_fraction":0.25}]}
			]}}}"#;
			let reading = parse(bytes, 1000).unwrap();
			let summary = reading.summary(1000);
			let primary = summary.five_hour.unwrap();
			assert_eq!(primary.used_percent, 90.);
			assert_eq!(primary.resets_at, Some(1767225600000));
			assert_eq!(summary.weekly.unwrap().used_percent, 75.);
			let next = reading.summary(1767225600000);
			assert_eq!(next.five_hour.unwrap().used_percent, 50.);
			assert_eq!(next.updated_at, 1000);
		}

		#[test]
		fn ignores_error_responses_counts_and_invalid_percentages() {
			assert!(parse(b"not JSON", 0).is_none());
			for (status, remaining) in [("ERROR", 0.), ("SUCCESS", -1.), ("SUCCESS", 1.01)] {
				let input = serde_json::json!({"status":status,"command":{"name":"usage","data":{"groups":[{"buckets":[{"window":"weekly","remaining_fraction":remaining},{"window":"5h","remaining_count":13}]}]}}});
				assert!(parse(input.to_string().as_bytes(), 0).is_none());
			}
		}

		#[test]
		fn reads_only_successful_subprocess_output() {
			#[cfg(windows)]
			let (bin, ok, err) = (
				Path::new("cmd.exe"),
				vec!["/d", "/c", "echo", "1.5.22"],
				vec!["/d", "/c", "exit", "2"],
			);
			#[cfg(not(windows))]
			let (bin, ok, err) =
				(Path::new("/bin/sh"), vec!["-c", "echo 1.5.22"], vec!["-c", "exit 2"]);
			let timeout = Duration::from_secs(5);
			assert!(supported(&run(bin, &ok, timeout).unwrap()));
			assert!(run(bin, &err, timeout).is_none());
		}
	}
}
