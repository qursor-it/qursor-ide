//! What one terminal's screen costs with its history full (specs/10-performance.md
//! P9): `cargo test -p qursor-core --release --test screen_memory -- --ignored --nocapture`.
//! A test binary of its own because it counts every allocation of the process.

use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicIsize, Ordering};

use qursor_core::services::screen::{Screen, SCROLLBACK};

struct Counting;

static LIVE: AtomicIsize = AtomicIsize::new(0);

unsafe impl GlobalAlloc for Counting {
	unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
		LIVE.fetch_add(layout.size() as isize, Ordering::Relaxed);
		unsafe { System.alloc(layout) }
	}

	unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
		LIVE.fetch_sub(layout.size() as isize, Ordering::Relaxed);
		unsafe { System.dealloc(ptr, layout) }
	}
}

#[global_allocator]
static ALLOC: Counting = Counting;

#[test]
#[ignore = "memory budget, see specs/10-performance.md P9"]
fn screen_memory_with_full_history() {
	let line = "x".repeat(200);
	let before = LIVE.load(Ordering::Relaxed);
	let mut screen = Screen::new(50, 200);
	// Lines exactly as wide as the screen: one row each, and every cell set.
	for _ in 0..SCROLLBACK + 50 {
		screen.feed(line.as_bytes());
		screen.feed(b"\r\n");
	}
	let bytes = LIVE.load(Ordering::Relaxed) - before;
	println!("scrollback_rows={SCROLLBACK} cols=200 screen_bytes={bytes}");
}
