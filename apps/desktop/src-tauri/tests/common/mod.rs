//! Helpers the integration tests share.

use std::path::PathBuf;

/// `target/<profile>/qursor-core`: the nearest folder above this test that
/// holds it. That was `target/<profile>/deps/<this test>` until cargo's
/// build-dir layout put the test deeper, under `build/<package>/<hash>/`.
pub fn core_binary() -> PathBuf {
	let exe = std::env::current_exe().unwrap();
	let name = format!("qursor-core{}", std::env::consts::EXE_SUFFIX);
	let bin = exe.ancestors().skip(1).map(|dir| dir.join(&name)).find(|bin| bin.is_file());
	bin.unwrap_or_else(|| {
		panic!("{name} is missing above {}: run `cargo build -p qursor-core` first", exe.display())
	})
}
