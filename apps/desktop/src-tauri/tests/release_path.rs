//! The app's blocking entry points run the way a release build runs them: on a
//! plain thread, with no tokio runtime entered, against the real core. Release
//! builds use `panic = "abort"`, so a panic here is the app crashing; the
//! poller's `guarded` would only log it, so these call the step directly.
//!
//! Needs the real binary, like `core_link.rs`: `cargo build -p qursor-core`.

use std::path::{Path, PathBuf};
use std::sync::Arc;

use factorai_lib::core_link::CoreCell;
use factorai_lib::refresh_counts_at_close;
use factorai_lib::services::usage::poller::go_step;
use factorai_lib::services::usage::store::UsageStore;
use qursor_core::test_support::runtime;
use serde_json::json;

/// `target/<profile>/qursor-core`, beside `target/<profile>/deps/<this test>`.
fn core_binary() -> PathBuf {
	let exe = std::env::current_exe().unwrap();
	let profile = exe.parent().and_then(Path::parent).unwrap();
	let bin = profile.join(format!("qursor-core{}", std::env::consts::EXE_SUFFIX));
	assert!(bin.is_file(), "{} is missing: run `cargo build -p qursor-core` first", bin.display());
	bin
}

/// A cell with its core linked, started on the test runtime.
fn linked_cell(root: &Path) -> Arc<CoreCell> {
	qursor_core::db::Db::open(root).unwrap();
	let cell = Arc::new(CoreCell::new(root.to_path_buf(), "test".into(), core_binary(), None));
	runtime().block_on(cell.link()).expect("the core starts");
	cell
}

/// Runs `f` where the poller and the close handler run: a std thread with no
/// runtime. A panic in it fails the test.
fn on_plain_thread(f: impl FnOnce() + Send + 'static) {
	assert!(tokio::runtime::Handle::try_current().is_err());
	std::thread::spawn(f).join().expect("panicked on a thread with no runtime");
}

#[test]
fn go_step_runs_on_a_plain_thread() {
	let tmp = tempfile::TempDir::new().unwrap();
	let cell = linked_cell(tmp.path());
	let store = Arc::new(UsageStore::load(tmp.path().join("usage.json")));
	let step_cell = cell.clone();
	on_plain_thread(move || go_step(&store, &step_cell));
	runtime().block_on(cell.shutdown());
}

#[test]
fn counts_at_close_are_refreshed_on_a_plain_thread() {
	let tmp = tempfile::TempDir::new().unwrap();
	let cell = linked_cell(tmp.path());
	let link = cell.ready().unwrap();
	runtime()
		.block_on(link.request(
			"shell.spawn",
			json!({"clientKey":"shell:t","projectId":"p1","cwd":tmp.path(),"cols":80,"rows":24}),
		))
		.unwrap();
	let closing = cell.clone();
	on_plain_thread(move || assert!(refresh_counts_at_close(&closing), "the counts are stale"));
	assert_eq!(cell.last_counts().0, 1, "the refresh did not reach the core");
	runtime().block_on(cell.shutdown());
}
