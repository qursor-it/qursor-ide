//! Show one path in the desktop's own file manager, with the file selected.
//!
//! The viewer already hands a file to whatever application owns its type
//! ("Open in default app", `plugin-shell`'s `open`). This answers the other
//! question a reader has about a path — *where does it live* — and the answer
//! is only useful if the file itself is highlighted: opening the containing
//! folder and leaving the reader to find the row again in a directory of two
//! hundred is most of the work still to do. See specs/05-features.md F7.
//!
//! **This is ours rather than `tauri-plugin-opener`'s** (ADR-0033). Two things
//! made the plugin the wrong shape here: a child it spawns inherits our
//! environment, which under an AppImage is the documented way to break another
//! GTK binary (see [`super::child_env`]), and its reveal has no route by which
//! this app's `PATH` fix reaches it.
//!
//! **Selection is not a portable idea, so each platform gets its own call.**
//!
//! - macOS: `open -R`, which is Finder's own reveal.
//! - Linux: `org.freedesktop.FileManager1.ShowItems` over the session bus —
//!   the freedesktop interface Nautilus, Dolphin, Nemo, Thunar and PCManFM all
//!   implement, and the only one of the three that selects the file. It is
//!   spoken through `dbus-send` rather than a D-Bus crate: one method call with
//!   no reply to read is not worth a dependency, and `dbus-send` is part of the
//!   same package as the bus this app is already talking to through GTK.
//! - Windows: the Shell API `SHOpenFolderAndSelectItems`, which opens the containing folder
//!   and highlights the requested file.
//!
//! The Linux fallback is `xdg-open` on the **parent directory**, for a desktop
//! whose file manager does not implement `FileManager1`. That loses the
//! selection, which is why it is the fallback and not the implementation.

use std::path::Path;
use std::process::{Command, Stdio};

use crate::error::{AppError, AppResult};

fn browser_file_url(path: &Path) -> AppResult<tauri::Url> {
	fn supported(path: &Path) -> bool {
		let ext =
			path.extension().and_then(|e| e.to_str()).unwrap_or_default().to_ascii_lowercase();
		matches!(
			ext.as_str(),
			"htm"
				| "html"
				| "xhtml"
				| "svg"
				| "pdf"
				| "txt"
				| "json"
				| "xml"
				| "png"
				| "jpg"
				| "jpeg"
				| "gif"
				| "webp"
				| "avif"
				| "bmp"
				| "ico"
				| "mp3"
				| "wav"
				| "ogg"
				| "mp4"
				| "webm"
				| "m4a"
		)
	}
	let invalid =
		|| AppError::InvalidInput("Choose a supported local file to open in the browser.".into());
	if !path.is_absolute() || !supported(path) {
		return Err(invalid());
	}
	#[cfg(windows)]
	if windows_shell_path(path).starts_with(r"\\") {
		return Err(invalid());
	}
	let resolved =
		path.canonicalize().map_err(|_| AppError::NotFound(path.display().to_string()))?;
	if !resolved.is_file() || !supported(&resolved) {
		return Err(invalid());
	}
	#[cfg(windows)]
	let resolved = std::path::PathBuf::from(windows_shell_path(&resolved));
	let url = tauri::Url::from_file_path(resolved).map_err(|_| invalid())?;
	if url.host().is_some() {
		return Err(invalid());
	}
	Ok(url)
}

pub fn open_in_browser(path: &str) -> AppResult<()> {
	let url = browser_file_url(Path::new(path))?;
	#[cfg(windows)]
	{
		let mut command = Command::new(browser_executable()?);
		command.arg(url.as_str()).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
		command
			.spawn()
			.map(|_| ())
			.map_err(|err| AppError::Process(format!("Could not launch browser: {err}")))
	}
	#[cfg(target_os = "macos")]
	{
		run(Command::new("/usr/bin/open").args(["-a", "Safari", url.as_str()]))
	}
	#[cfg(target_os = "linux")]
	{
		let mut settings = Command::new("xdg-settings");
		super::child_env::changes_for_current_env().apply_to_command(&mut settings);
		let result = settings
			.args(["get", "default-web-browser"])
			.output()
			.map_err(|e| AppError::Process(e.to_string()))?;
		let browser = String::from_utf8_lossy(&result.stdout);
		let id = browser.trim();
		if !result.status.success()
			|| !id.ends_with(".desktop")
			|| id.starts_with('-')
			|| id.contains('/')
		{
			return Err(AppError::Process("No default browser found".into()));
		}
		run(Command::new("gtk-launch").args([id, url.as_str()]))
	}
}

#[cfg(windows)]
fn browser_executable() -> AppResult<std::path::PathBuf> {
	use std::os::windows::ffi::OsStringExt;
	use windows_sys::Win32::UI::Shell::{
		AssocQueryStringW, ASSOCF_IS_PROTOCOL, ASSOCSTR_EXECUTABLE,
	};
	let mut buf = vec![0u16; 32768];
	let mut size = buf.len() as u32;
	// SAFETY: the protocol is NUL terminated and size counts writable UTF-16 units.
	let hr = unsafe {
		AssocQueryStringW(
			ASSOCF_IS_PROTOCOL,
			ASSOCSTR_EXECUTABLE,
			windows_sys::w!("https"),
			std::ptr::null(),
			buf.as_mut_ptr(),
			&mut size,
		)
	};
	let exe = std::path::PathBuf::from(std::ffi::OsString::from_wide(
		&buf[..buf.iter().position(|c| *c == 0).unwrap_or_default()],
	));
	if hr != 0 || !exe.is_absolute() || !exe.is_file() {
		return Err(AppError::Process("No default browser found".into()));
	}
	Ok(exe)
}

/// Reveal `path` — the containing folder, with `path` selected in it.
///
/// `path` must be absolute and must exist. Both are checked here rather than
/// left to the platform: a file manager handed a path that has gone opens the
/// user's home directory on some desktops and nothing at all on others, and
/// "nothing happened" is the one outcome a reader cannot tell from a bug in
/// this app.
pub fn reveal(path: &str) -> AppResult<()> {
	let path = Path::new(path);
	if !path.is_absolute() {
		return Err(AppError::InvalidInput(format!(
			"reveal needs an absolute path, got {}",
			path.display()
		)));
	}
	// `symlink_metadata`, so revealing a symlink reveals the link itself. That
	// is the row the reader clicked, and the tree already flags a link whose
	// target leaves the project rather than following it.
	if path.symlink_metadata().is_err() {
		return Err(AppError::NotFound(path.display().to_string()));
	}
	platform_reveal(path)
}

#[cfg(target_os = "macos")]
fn platform_reveal(path: &Path) -> AppResult<()> {
	// `-R` is reveal: Finder comes forward with the enclosing folder open and
	// the item selected. `open` exits as soon as Finder has been told.
	run(Command::new("open").arg("-R").arg(path))
}

#[cfg(target_os = "linux")]
fn platform_reveal(path: &Path) -> AppResult<()> {
	// `--print-reply` is load-bearing and not for its output, which is thrown
	// away. Without it the call goes out with no reply expected, the bus
	// answers a missing `FileManager1` to nobody, and `dbus-send` exits 0 —
	// so the fallback below would never run on the desktops that need it.
	// `--reply-timeout` bounds the wait, because the name is bus-activatable
	// and a cold file manager is a process start.
	let mut dbus = Command::new("dbus-send");
	dbus.arg("--session")
		.arg("--print-reply")
		.arg("--reply-timeout=3000")
		.arg("--dest=org.freedesktop.FileManager1")
		.arg("--type=method_call")
		.arg("/org/freedesktop/FileManager1")
		.arg("org.freedesktop.FileManager1.ShowItems")
		.arg(format!("array:string:{}", file_uri(path)))
		// The startup id, which we have none of. Empty is what the interface
		// says to send then.
		.arg("string:");
	if run(&mut dbus).is_ok() {
		return Ok(());
	}

	// No `FileManager1` on this desktop, or no `dbus-send` to ask it with. The
	// folder without the selection is worth more than an error.
	let folder = path.parent().unwrap_or(path);
	run(Command::new("xdg-open").arg(folder))
}

#[cfg(windows)]
fn platform_reveal(path: &Path) -> AppResult<()> {
	use windows_sys::Win32::{
		Foundation::RPC_E_CHANGED_MODE,
		System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED},
		UI::Shell::{ILCreateFromPathW, ILFree, SHOpenFolderAndSelectItems},
	};
	let wide: Vec<_> = windows_shell_path(path).encode_utf16().chain([0]).collect();
	// SAFETY: this thread balances each successful COM initialization. The NUL-terminated
	// path lives through parsing and the shell owns no reference after the call returns.
	unsafe {
		let init = CoInitializeEx(std::ptr::null(), COINIT_APARTMENTTHREADED as u32);
		if init < 0 && init != RPC_E_CHANGED_MODE {
			return Err(AppError::Process(format!("COM initialization failed ({init:#x})")));
		}
		let item = ILCreateFromPathW(wide.as_ptr());
		let result = if item.is_null() {
			Err(AppError::NotFound(path.display().to_string()))
		} else {
			let hr = SHOpenFolderAndSelectItems(item, 0, std::ptr::null(), 0);
			ILFree(item);
			if hr < 0 {
				Err(AppError::Process(format!("Explorer could not select the file ({hr:#x})")))
			} else {
				Ok(())
			}
		};
		if init >= 0 {
			CoUninitialize()
		}
		result
	}
}

/// Explorer does not accept the extended-length prefix Rust may return from
/// canonicalization. Convert it to the ordinary drive or UNC spelling it uses.
#[cfg(windows)]
fn windows_shell_path(path: &Path) -> String {
	let path = path.to_string_lossy();
	let lower = path.to_ascii_lowercase();
	if lower.starts_with(r"\\?\unc\") {
		format!(r"\{}", &path[7..])
	} else if lower.starts_with(r"\\?\") {
		path[4..].to_string()
	} else {
		path.into_owned()
	}
}

#[cfg(not(windows))]
/// Run `cmd` to completion with the environment a child of this process should
/// get, and turn anything but success into a `Process` error.
///
/// **The environment is the reason this is not two lines inline.** Every
/// command here ends up starting a GTK application — `xdg-open` by exec'ing
/// one, `dbus-send` by activating one on the bus — and handing that our own
/// environment is [`super::child_env`]'s whole subject: under an AppImage,
/// `LD_LIBRARY_PATH` points at a squashfs mount holding *our* WebKitGTK, and a
/// file manager that loads it cannot find its own helper processes.
///
/// Waited on rather than detached, because the exit status is what chooses the
/// fallback above. All three of these return as soon as they have handed the
/// path over, so there is nothing here that a reader waits on.
fn run(cmd: &mut Command) -> AppResult<()> {
	// Output is diagnostics for a call whose result is an exit code — a reply
	// blob from `dbus-send`, an `xdg-open` usage line — and inheriting stdio
	// would put it in whatever terminal happened to launch the app.
	cmd.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
	super::child_env::changes_for_current_env().apply_to_command(cmd);

	let program = cmd.get_program().to_string_lossy().into_owned();
	let status =
		cmd.status().map_err(|e| AppError::Process(format!("could not run {program}: {e}")))?;
	if status.success() {
		return Ok(());
	}
	Err(AppError::Process(format!("{program} failed: {status}")))
}

/// A `file://` URI for an absolute path, percent-encoded per RFC 3986.
///
/// Encoded from the path's **bytes**, not from a `String`: a Unix path is not
/// required to be UTF-8, and a lossy conversion would produce a URI naming a
/// different file (or no file) rather than failing.
///
/// Everything outside RFC 3986's unreserved set is escaped, `/` excepted since
/// it is the path separator we are building with. That is wider than strictly
/// necessary — `dbus-send` would pass a literal `@` through — but a URI with
/// nothing left to interpret cannot be reinterpreted, and the receiver is a
/// file manager we did not write.
#[cfg(target_os = "linux")]
fn file_uri(path: &Path) -> String {
	use std::fmt::Write;
	use std::os::unix::ffi::OsStrExt;

	let mut out = String::from("file://");
	for &byte in path.as_os_str().as_bytes() {
		match byte {
			b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'.' | b'_' | b'~' | b'/' => {
				out.push(byte as char);
			}
			// Infallible into a String; the result is discarded rather than
			// unwrapped so this stays free of `unwrap` (§ "Code style").
			_ => {
				let _ = write!(out, "%{byte:02X}");
			}
		}
	}
	out
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn browser_only_opens_local_supported_files() -> anyhow::Result<()> {
		let dir = tempfile::tempdir()?;
		let html = dir.path().join("a #100%.HTML");
		std::fs::write(&html, "test")?;
		let url = browser_file_url(&html)?;
		assert_eq!(url.scheme(), "file");
		assert!(url.as_str().ends_with("a%20%23100%25.HTML"));
		assert!(browser_file_url(Path::new("relative.html")).is_err());
		assert!(browser_file_url(Path::new("https://example.test/a.html")).is_err());
		let exe = dir.path().join("test.html.exe");
		std::fs::write(&exe, "test")?;
		assert!(browser_file_url(&exe).is_err());
		let folder = dir.path().join("folder.html");
		std::fs::create_dir(&folder)?;
		assert!(browser_file_url(&folder).is_err());
		Ok(())
	}

	#[cfg(windows)]
	#[test]
	fn explorer_paths_drop_extended_drive_and_unc_prefixes() {
		assert_eq!(
			windows_shell_path(Path::new(r"\\?\C:\Users\Alice\repo\file.txt")),
			r"C:\Users\Alice\repo\file.txt"
		);
		assert_eq!(
			windows_shell_path(Path::new(r"\\?\UNC\server\share\repo\file.txt")),
			r"\\server\share\repo\file.txt"
		);
	}

	#[test]
	fn reveal_refuses_a_relative_path() {
		// The renderer only ever holds absolute paths, and a relative one here
		// would be resolved against *our* cwd, which is not the project's.
		let err = reveal("src/lib.rs").unwrap_err();
		assert!(matches!(err, AppError::InvalidInput(_)), "got {err:?}");
	}

	#[test]
	fn reveal_of_a_missing_path_is_not_found() {
		let dir = tempfile::tempdir().unwrap();
		let gone = dir.path().join("never-existed.txt");
		let err = reveal(&gone.to_string_lossy()).unwrap_err();
		assert!(matches!(err, AppError::NotFound(_)), "got {err:?}");
	}

	#[cfg(target_os = "linux")]
	#[test]
	fn file_uri_keeps_an_ordinary_path_readable() {
		assert_eq!(file_uri(Path::new("/home/x/notes.md")), "file:///home/x/notes.md");
	}

	#[cfg(target_os = "linux")]
	#[test]
	fn file_uri_escapes_what_a_shell_or_a_uri_would_read() {
		// A space, a `#` (which would truncate the URI at a fragment), and a
		// `%` (which would make the rest of the path look pre-encoded).
		assert_eq!(file_uri(Path::new("/tmp/a b/c#d%e.txt")), "file:///tmp/a%20b/c%23d%25e.txt");
	}

	#[cfg(target_os = "linux")]
	#[test]
	fn file_uri_escapes_non_utf8_bytes_rather_than_losing_them() {
		use std::ffi::OsStr;
		use std::os::unix::ffi::OsStrExt;

		// `0xFF` is not valid UTF-8 and is a legal byte in a Unix filename. A
		// lossy conversion would replace it with U+FFFD and name another file.
		let path = std::path::PathBuf::from(OsStr::from_bytes(b"/tmp/\xff.txt"));
		assert_eq!(file_uri(&path), "file:///tmp/%FF.txt");
	}
}
