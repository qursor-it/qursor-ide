//! Ending what is left of a terminal's session (#27).
//!
//! A shell is started as a session leader (portable-pty and herdr both
//! `setsid` it), so the session id is the shell's pid. Signalling the shell
//! leaves a job that ignores SIGHUP running, reparented to PID 1: this sweeps
//! the session, TERM (and CONT, for a stopped job) then KILL after half a
//! second. A process that ran `setsid` itself has left the session and is not
//! touched, as on any terminal.

#[cfg(unix)]
use std::time::{Duration, Instant};

/// End every process still in session `sid`.
///
/// `ours`: the caller holds the leader as its own child (it may be a zombie
/// not yet reaped, or still alive), so a live process with that pid is the
/// leader and is ended too. Otherwise the leader is known to be gone, and a
/// live process with its pid leads a new session that reused it: nothing here
/// is touched.
#[cfg(unix)]
pub fn end_session(sid: u32, ours: bool) {
	let Ok(sid) = i32::try_from(sid) else { return };
	let pids = members(sid);
	if pids.is_empty() || (!ours && pids.contains(&sid)) {
		return;
	}
	signal(&pids, libc::SIGTERM);
	signal(&pids, libc::SIGCONT);
	let deadline = Instant::now() + Duration::from_millis(500);
	while Instant::now() < deadline {
		if members(sid).is_empty() {
			return;
		}
		std::thread::sleep(Duration::from_millis(25));
	}
	signal(&members(sid), libc::SIGKILL);
}

/// Windows ends a terminal's tree with its job object.
#[cfg(not(unix))]
pub fn end_session(_sid: u32, _ours: bool) {}

#[cfg(unix)]
fn signal(pids: &[i32], sig: libc::c_int) {
	for &pid in pids {
		// SAFETY: plain kill(2); a pid that has exited since it was listed fails.
		unsafe { libc::kill(pid, sig) };
	}
}

/// Live pids whose session is `sid`. A zombie is dead already: no signal
/// reaches it, and waiting for its parent to reap it would only stall a sweep.
#[cfg(unix)]
fn members(sid: i32) -> Vec<i32> {
	all_pids()
		.into_iter()
		// SAFETY: getsid(2) only reads; a pid gone since it was listed returns -1.
		.filter(|&pid| unsafe { libc::getsid(pid) } == sid && !zombie(pid))
		.collect()
}

#[cfg(target_os = "linux")]
fn zombie(pid: i32) -> bool {
	std::fs::read_to_string(format!("/proc/{pid}/stat"))
		.ok()
		// The state follows the command name, which may hold ')'.
		.and_then(|s| s.rsplit_once(')').map(|(_, rest)| rest.trim_start().starts_with('Z')))
		.unwrap_or(false)
}

/// shortcut: zombies count as members elsewhere, so a sweep may wait out its
/// half second for one; read `proc_pidinfo` if that shows on macOS.
#[cfg(all(unix, not(target_os = "linux")))]
fn zombie(_pid: i32) -> bool {
	false
}

#[cfg(target_os = "linux")]
fn all_pids() -> Vec<i32> {
	let Ok(dir) = std::fs::read_dir("/proc") else { return Vec::new() };
	dir.filter_map(|e| e.ok()?.file_name().to_str()?.parse().ok()).collect()
}

#[cfg(target_os = "macos")]
fn all_pids() -> Vec<i32> {
	// SAFETY: a null buffer asks for the count; the second call fills at most
	// `buf.len()` pids, with room left for processes started in between.
	unsafe {
		let n = libc::proc_listallpids(std::ptr::null_mut(), 0);
		if n <= 0 {
			return Vec::new();
		}
		let mut buf = vec![0i32; n as usize + 64];
		let bytes = (buf.len() * std::mem::size_of::<i32>()) as libc::c_int;
		let got = libc::proc_listallpids(buf.as_mut_ptr().cast(), bytes);
		buf.truncate(got.max(0) as usize);
		buf
	}
}

/// shortcut: other unixes list no pids, so only the shell is signalled; port
/// `all_pids` if one becomes a target.
#[cfg(all(unix, not(any(target_os = "linux", target_os = "macos"))))]
fn all_pids() -> Vec<i32> {
	Vec::new()
}

#[cfg(all(test, unix))]
mod tests {
	use super::*;
	use std::os::unix::process::CommandExt;

	#[test]
	fn a_session_is_ended_with_a_job_that_ignores_hup() {
		// A leader of its own session, with a job that ignores HUP.
		let mut leader = std::process::Command::new("sh");
		leader.args(["-c", "trap '' HUP; sleep 7777 & wait"]);
		// SAFETY: setsid is async-signal-safe, as pre_exec requires.
		unsafe {
			leader.pre_exec(|| {
				libc::setsid();
				Ok(())
			});
		}
		let mut leader = leader.spawn().unwrap();
		let sid = leader.id();
		let deadline = Instant::now() + Duration::from_secs(5);
		while members(sid as i32).len() < 2 {
			assert!(Instant::now() < deadline, "the job never started");
			std::thread::sleep(Duration::from_millis(20));
		}
		end_session(sid, true);
		let _ = leader.wait();
		assert!(members(sid as i32).is_empty(), "the session outlived its sweep");
	}

	#[test]
	fn a_reused_leader_pid_is_left_alone_unless_ours() {
		// Our own process leads no session of its pid: nothing matches.
		end_session(std::process::id(), false);
		// pid 1 leads its own session and is not ours: the guard keeps it.
		end_session(1, false);
	}
}
