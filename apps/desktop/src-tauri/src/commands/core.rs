//! The app's side of locus-core (docs/superpowers/specs/2026-11-26-local-core-design.md §1-§3):
//! where the renderer finds it, and what the app shows for it.

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::{AppHandle, State};

use crate::core_link::{CoreEndpoint, SuspendedAll};
use crate::error::AppResult;
use crate::services::attention::AttentionNotice;
use crate::state::AppState;

/// Where the core listens and the secret it wants. Waits for the link, which
/// setup starts off the main thread, so the window never waits on the core.
#[tauri::command]
pub async fn core_endpoint(state: State<'_, AppState>) -> AppResult<CoreEndpoint> {
	Ok(state.core.link().await?.endpoint())
}

/// Suspend every Claude session and stop the core with every other terminal
/// before the updater relaunches the app (F14): `relaunch()` fires no
/// `CloseRequested`, and an installer must not meet a running `locus-core`.
/// The new version resumes each session when its tab is back in front. The
/// renderer has asked the quit guard's question already (`RestartConfirm`).
#[tauri::command]
pub async fn core_suspend_all(state: State<'_, AppState>) -> AppResult<SuspendedAll> {
	state.chat.cancel_all();
	state.intelligence.cancel_all();
	state.core.suspend_all().await
}

/// The update did not install after `core_suspend_all`: the app takes a core
/// again, which brings the suspended sessions back, and "Update now" can retry.
#[tauri::command]
pub fn core_resume_after_failed_update(state: State<'_, AppState>) {
	state.core.resume_after_failed_update();
}

/// One sentence if the other Locus's core is running (the dev build beside
/// the installed app, issue #11). Asked on boot and answered once per app run:
/// a reloaded renderer is not told again.
#[tauri::command]
pub fn sibling_core_notice(app: AppHandle, state: State<'_, AppState>) -> Option<String> {
	static TOLD: AtomicBool = AtomicBool::new(false);
	if TOLD.swap(true, Ordering::Relaxed) {
		return None;
	}
	crate::core_link::sibling_core_notice(&state.data_dir, &app.config().identifier)
}

/// A session wants you and no window is in front (F32): the core decided, the
/// app shows it.
#[tauri::command]
pub fn attention_show(app: AppHandle, notice: AttentionNotice) {
	crate::services::attention::show(&app, &notice);
}
