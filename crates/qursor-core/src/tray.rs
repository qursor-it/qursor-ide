//! The core's tray icon on Windows (docs/superpowers/specs/2026-11-26-local-core-design.md §2):
//! while no app is open and sessions run or wait suspended, it says how many,
//! so none is forgotten. While its menu is open, Windows runs the menu's own
//! loop: a show, hide or label change waits for the menu to close (accepted).

use std::time::Duration;

/// How long a starting core keeps the tray hidden while no client has joined:
/// the app that started it connects well within it, and the icon would only
/// flash.
pub const TRAY_WARM_UP: Duration = Duration::from_secs(10);

/// Whether the tray may show at all: once a client has joined, or the warm-up
/// passed with none.
pub fn tray_warmed_up(joined: bool, since_start: Duration) -> bool {
	joined || since_start >= TRAY_WARM_UP
}

/// "2 active · 3 suspended"; a count of zero is left out.
pub fn tray_label(active: usize, suspended: usize) -> String {
	let mut parts = Vec::new();
	if active > 0 {
		parts.push(format!("{active} active"));
	}
	if suspended > 0 {
		parts.push(format!("{suspended} suspended"));
	}
	parts.join(" · ")
}

/// Shown only while no app or renderer is connected and a PTY lives or a
/// session waits suspended.
pub fn tray_visible(clients: usize, live: usize, suspended: usize) -> bool {
	clients == 0 && live + suspended > 0
}

#[cfg(all(windows, feature = "tray"))]
pub(crate) use self::windows::{Command, Tray};

/// A `qursor-tray` thread owns the icon and runs a Win32 message loop, which
/// the icon's hidden window and its menu need. Commands come over a channel;
/// a thread message wakes the loop to read them.
#[cfg(all(windows, feature = "tray"))]
mod windows {
	use std::sync::mpsc;
	use std::thread::JoinHandle;

	use anyhow::Context;
	use tracing::warn;
	use tray_icon::menu::{Menu, MenuEvent, MenuItem};
	use tray_icon::{Icon, TrayIcon, TrayIconBuilder, TrayIconEvent};
	use windows_sys::Win32::System::Threading::GetCurrentThreadId;
	use windows_sys::Win32::UI::WindowsAndMessaging::{
		DispatchMessageW, GetMessageW, PeekMessageW, PostThreadMessageW, TranslateMessage, MSG,
		PM_NOREMOVE, WM_APP,
	};

	use super::tray_label;

	/// The app's own 32 px icon, 8-bit RGBA.
	const ICON: &[u8] = include_bytes!("../../../apps/desktop/src-tauri/icons/32x32.png");

	pub(crate) enum Command {
		Show { active: usize, suspended: usize },
		Hide,
		Quit,
	}

	pub(crate) struct Tray {
		tx: mpsc::Sender<Command>,
		thread_id: u32,
		thread: JoinHandle<()>,
	}

	impl Tray {
		/// Starts hidden. `quit` runs on the tray's thread when "Stop all and
		/// quit" is picked.
		pub(crate) fn start(quit: impl Fn() + Send + 'static) -> anyhow::Result<Tray> {
			let (tx, rx) = mpsc::channel();
			let (ready_tx, ready_rx) = mpsc::sync_channel(1);
			let thread =
				std::thread::Builder::new().name("qursor-tray".into()).spawn(move || {
					// SAFETY: a zeroed MSG is a valid out-parameter. The peek creates
					// this thread's message queue, so no wake-up is posted before it
					// exists.
					unsafe {
						let mut msg: MSG = std::mem::zeroed();
						PeekMessageW(&mut msg, std::ptr::null_mut(), 0, 0, PM_NOREMOVE);
					}
					run(rx, ready_tx, quit);
				})?;
			let thread_id =
				ready_rx.recv().context("the tray thread ended before it started")??;
			Ok(Tray { tx, thread_id, thread })
		}

		pub(crate) fn send(&self, command: Command) {
			if self.tx.send(command).is_err() {
				return warn!("the tray thread is gone");
			}
			// SAFETY: a plain post to a thread that has a message queue.
			if unsafe { PostThreadMessageW(self.thread_id, WM_APP, 0, 0) } == 0 {
				warn!(error = %std::io::Error::last_os_error(), "could not wake the tray");
			}
		}

		/// Removes the icon and waits for its thread: an icon left behind by a
		/// dead process stays in the tray until the mouse passes over it.
		pub(crate) fn quit(self) {
			self.send(Command::Quit);
			if self.thread.join().is_err() {
				warn!("the tray thread panicked");
			}
		}
	}

	/// Answers `ready` with this thread's id once the menu and the icon are
	/// built, or with why they could not be: a tray that cannot be built fails
	/// `start`, once, rather than warn on every update sent to a thread that is gone.
	fn run(
		rx: mpsc::Receiver<Command>,
		ready: mpsc::SyncSender<anyhow::Result<u32>>,
		quit: impl Fn(),
	) {
		// Clicks on the icon itself do nothing; without a handler they would
		// pile up in the crate's channel.
		TrayIconEvent::set_event_handler(Some(|_| {}));
		let open = MenuItem::new("Open Qursor IDE", true, None);
		let stop = MenuItem::new("Stop all and quit", true, None);
		let menu = Menu::new();
		let built = menu
			.append_items(&[&open, &stop])
			.context("could not build the tray menu")
			.and_then(|()| icon().context("could not load the tray icon"));
		let icon = match built {
			Ok(icon) => icon,
			Err(error) => {
				let _ = ready.send(Err(error));
				return;
			}
		};
		// SAFETY: no arguments, no failure.
		let _ = ready.send(Ok(unsafe { GetCurrentThreadId() }));
		let mut tray: Option<TrayIcon> = None;
		// SAFETY: a zeroed MSG is a valid out-parameter.
		let mut msg: MSG = unsafe { std::mem::zeroed() };
		// 0 is WM_QUIT and -1 an error; nothing here posts WM_QUIT.
		// SAFETY: `msg` outlives the calls; a null window reads the thread's queue.
		while unsafe { GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) } > 0 {
			// SAFETY: `msg` was just filled by GetMessageW.
			unsafe {
				TranslateMessage(&msg);
				DispatchMessageW(&msg);
			}
			while let Ok(event) = MenuEvent::receiver().try_recv() {
				if event.id == *open.id() {
					open_app();
				} else if event.id == *stop.id() {
					quit();
				}
			}
			while let Ok(command) = rx.try_recv() {
				match command {
					Command::Show { active, suspended } => {
						let label = tray_label(active, suspended);
						match &tray {
							Some(shown) => {
								if let Err(error) = shown.set_tooltip(Some(&label)) {
									warn!(%error, "could not update the tray label");
								}
							}
							None => match TrayIconBuilder::new()
								.with_icon(icon.clone())
								.with_tooltip(&label)
								.with_menu(Box::new(menu.clone()))
								.build()
							{
								Ok(shown) => tray = Some(shown),
								Err(error) => warn!(%error, "could not show the tray icon"),
							},
						}
					}
					// Dropping the icon removes it from the tray.
					Command::Hide => tray = None,
					Command::Quit => return,
				}
			}
		}
	}

	fn icon() -> anyhow::Result<Icon> {
		let mut reader = png::Decoder::new(std::io::Cursor::new(ICON)).read_info()?;
		let mut rgba = vec![0; reader.output_buffer_size().context("the icon is too large")?];
		let info = reader.next_frame(&mut rgba)?;
		Ok(Icon::from_rgba(rgba, info.width, info.height)?)
	}

	/// Plan 3 changes this. The app is started detached: the core never waits
	/// for it and does not end it.
	fn open_app() {
		let result = std::env::current_exe().and_then(|exe| {
			std::process::Command::new(exe.with_file_name("qursor-ide.exe")).spawn()
		});
		if let Err(error) = result {
			warn!(%error, "could not open Qursor IDE");
		}
	}

	#[cfg(test)]
	mod tests {
		#[test]
		fn the_bundled_icon_decodes() {
			super::icon().unwrap();
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn label_leaves_out_zero_counts() {
		assert_eq!(tray_label(1, 0), "1 active");
		assert_eq!(tray_label(2, 3), "2 active · 3 suspended");
		assert_eq!(tray_label(0, 1), "1 suspended");
	}

	#[test]
	fn waits_for_a_first_client_or_the_warm_up() {
		assert!(!tray_warmed_up(false, Duration::from_secs(9)));
		assert!(tray_warmed_up(true, Duration::ZERO));
		assert!(tray_warmed_up(false, TRAY_WARM_UP));
	}

	#[test]
	fn visible_only_with_no_app_and_something_running() {
		// (clients, live, suspended) -> shown.
		let cases = [
			(0, 1, 0, true),
			(0, 0, 1, true),
			(0, 2, 3, true),
			(0, 0, 0, false),
			(1, 1, 0, false),
			(1, 0, 1, false),
			(2, 0, 0, false),
		];
		for (clients, live, suspended, want) in cases {
			assert_eq!(
				tray_visible(clients, live, suspended),
				want,
				"{clients} {live} {suspended}"
			);
		}
	}
}
