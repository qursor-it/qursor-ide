//! The two real implementations: Credential Manager (or the platform's keychain)
//! and a process list. Neither is exercised by the tests except through
//! `#[ignore]`d ones, which touch the real machine.

use std::path::PathBuf;

use anyhow::{anyhow, Result};

use crate::{KeyStore, Processes, KEYCHAIN_USER};

pub struct OsKeychain;

impl OsKeychain {
	fn entry(service: &str) -> Result<keyring::Entry> {
		keyring::Entry::new(service, KEYCHAIN_USER).map_err(|e| anyhow!("keychain: {e}"))
	}
}

impl KeyStore for OsKeychain {
	fn get(&self, service: &str) -> Result<Option<Vec<u8>>> {
		match Self::entry(service)?.get_secret() {
			Ok(k) => Ok(Some(k)),
			Err(keyring::Error::NoEntry) => Ok(None),
			Err(e) => Err(anyhow!("keychain: {e}")),
		}
	}
	fn set(&self, service: &str, key: &[u8]) -> Result<()> {
		Self::entry(service)?.set_secret(key).map_err(|e| anyhow!("keychain: {e}"))
	}
	fn delete(&self, service: &str) -> Result<()> {
		match Self::entry(service)?.delete_credential() {
			Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
			Err(e) => Err(anyhow!("keychain: {e}")),
		}
	}
}

/// The earlier app's processes: any image under its install folder, and the
/// core wherever it runs from. WebView2's children exit with the app and are not
/// listed: the earlier app's own process is what holds them.
pub struct OsProcesses {
	pub install_dir: Option<PathBuf>,
}

impl Processes for OsProcesses {
	/// Only for the released install: a development folder migrated by hand
	/// belongs to a build the user closes themselves, while the installed app
	/// may rightly keep running.
	#[cfg(windows)]
	fn running(&self) -> Result<Vec<String>> {
		match self.install_dir.as_deref() {
			Some(dir) => windows::running(Some(dir)),
			None => Ok(Vec::new()),
		}
	}
	#[cfg(not(windows))]
	fn running(&self) -> Result<Vec<String>> {
		Ok(Vec::new())
	}
	/// Chromium holds `lockfile` open without sharing for as long as the profile is in use.
	#[cfg(windows)]
	fn profile_locked(&self, lockfile: &std::path::Path) -> bool {
		use std::os::windows::fs::OpenOptionsExt;
		std::fs::OpenOptions::new().read(true).share_mode(0).open(lockfile).is_err()
	}
	#[cfg(not(windows))]
	fn profile_locked(&self, _lockfile: &std::path::Path) -> bool {
		false
	}
}

#[cfg(windows)]
mod windows {
	use std::path::Path;

	use anyhow::{anyhow, Result};
	use windows_sys::Win32::Foundation::{CloseHandle, ERROR_NO_MORE_FILES, INVALID_HANDLE_VALUE};
	use windows_sys::Win32::System::Diagnostics::ToolHelp::{
		CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
		TH32CS_SNAPPROCESS,
	};
	use windows_sys::Win32::System::Threading::{
		OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
	};

	const IMAGES: [&str; 2] = ["qursor-core.exe", "qursor-ide.exe"];

	fn image_path(pid: u32) -> Option<String> {
		let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
		if handle.is_null() {
			return None;
		}
		let mut buf = vec![0u16; 1024];
		let mut len = buf.len() as u32;
		let ok = unsafe { QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut len) };
		unsafe { CloseHandle(handle) };
		(ok != 0).then(|| String::from_utf16_lossy(&buf[..len as usize]))
	}

	pub fn running(install_dir: Option<&Path>) -> Result<Vec<String>> {
		let dir = install_dir
			.map(|d| format!("{}\\", d.to_string_lossy().trim_end_matches('\\')).to_lowercase());
		let snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) };
		if snapshot == INVALID_HANDLE_VALUE {
			return Err(anyhow!("process list: {}", std::io::Error::last_os_error()));
		}
		let mut entry = PROCESSENTRY32W {
			dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
			..Default::default()
		};
		let mut found = Vec::new();
		let mut more = unsafe { Process32FirstW(snapshot, &mut entry) } != 0;
		while more {
			let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
			let name = String::from_utf16_lossy(&entry.szExeFile[..len]);
			let path = image_path(entry.th32ProcessID);
			let under_install = match (&dir, &path) {
				(Some(d), Some(p)) => p.to_lowercase().starts_with(d.as_str()),
				_ => false,
			};
			if under_install || IMAGES.iter().any(|i| name.eq_ignore_ascii_case(i)) {
				found.push(format!("{} (pid {})", path.unwrap_or(name), entry.th32ProcessID));
			}
			more = unsafe { Process32NextW(snapshot, &mut entry) } != 0;
		}
		let last = std::io::Error::last_os_error();
		unsafe { CloseHandle(snapshot) };
		if last.raw_os_error() != Some(ERROR_NO_MORE_FILES as i32) {
			return Err(anyhow!("process list: {last}"));
		}
		Ok(found)
	}
}
