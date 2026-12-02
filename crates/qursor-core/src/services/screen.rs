//! A terminal's screen kept in the core, so a client that attaches late can be
//! sent what it missed (docs/superpowers/specs/2026-11-26-local-core-design.md
//! §4, "Stato dello schermo nel core").
//!
//! Fed by the flusher with exactly the bytes it emits, under the same lock: a
//! snapshot taken under that lock is cut at an emit boundary, never ahead of it.

use std::num::NonZeroU16;

/// Rows of history each terminal keeps beyond its screen. 10,000 cost about
/// 62 MiB at 200 columns, past the 32 MiB a terminal may take
/// (specs/10-performance.md P9): half that.
pub const SCROLLBACK: usize = 5_000;

/// The most a snapshot may weigh (design §4's 4 MiB). A full history coloured
/// cell by cell is about 19 MiB, past the 8 MiB a client may have queued before
/// it is dropped (`MAX_QUEUED`): the oldest history rows go first.
pub const SNAPSHOT_MAX: usize = 4 * 1024 * 1024;

/// The window title, which vt100 reports to a callback instead of keeping.
#[derive(Default)]
struct Title(Vec<u8>);

impl vt100::Callbacks for Title {
	fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
		self.0.clear();
		self.0.extend_from_slice(title);
	}
}

pub struct Screen {
	parser: vt100::Parser<Title>,
}

fn nz(v: u16) -> NonZeroU16 {
	NonZeroU16::new(v).unwrap_or(NonZeroU16::MIN)
}

impl Screen {
	pub fn new(rows: u16, cols: u16) -> Self {
		Self {
			parser: vt100::Parser::new_with_callbacks(
				nz(rows),
				nz(cols),
				SCROLLBACK,
				Title::default(),
			),
		}
	}

	pub fn feed(&mut self, bytes: &[u8]) {
		self.parser.process(bytes);
	}

	pub fn resize(&mut self, rows: u16, cols: u16) {
		self.parser.set_size(nz(rows), nz(cols));
	}

	/// Bytes that, written to an empty terminal of the same size, reproduce
	/// history, screen, cursor, input and mouse modes, and title.
	///
	/// The history goes first as plain lines, every row of the main grid, so the
	/// rows above the screen scroll into the receiver's scrollback; then the
	/// screen is cleared and drawn exactly, which also places the cursor.
	///
	/// **On the alternate screen the history is left out**: vt100 shows only
	/// the active grid. The receiver lands on the alternate screen with the
	/// main one blank, and gets the history with the next snapshot taken after
	/// the program leaves it.
	///
	/// **Past [`SNAPSHOT_MAX`] the oldest history rows are dropped**, at a row
	/// break, and what is left starts with an SGR reset. The basic format writes
	/// only attribute changes, so the first rows kept can miss a colour set in a
	/// dropped one until the next change.
	pub fn snapshot(&self) -> Vec<u8> {
		let screen = self.parser.screen();
		let mut tail = Vec::new();
		tail.extend_from_slice(screen.contents_formatted().as_bytes());
		tail.extend_from_slice(screen.input_mode_formatted().as_bytes());
		let title = &self.parser.callbacks().0;
		if !title.is_empty() {
			tail.extend_from_slice(b"\x1b]0;");
			tail.extend_from_slice(title);
			tail.push(0x07);
		}
		if screen.alternate_screen() {
			return [b"\x1b[?1049h".as_slice(), &tail].concat();
		}
		let mut rows = String::new();
		screen
			.write_contents_formatted_basic(
				&mut rows,
				vt100::capture::BasicFormattedCaptureRange::Full(&mut Default::default()),
			)
			.expect("writing to a String cannot fail");
		// The basic format ends rows with a bare `\n`, a line feed that keeps
		// the column on a real terminal.
		let rows = rows.replace('\n', "\r\n").into_bytes();
		const RESET: &[u8] = b"\x1b[0m";
		let budget = SNAPSHOT_MAX.saturating_sub(tail.len() + RESET.len());
		if rows.len() <= budget {
			return [rows, tail].concat();
		}
		let from = rows.len() - budget;
		let cut =
			rows[from..].windows(2).position(|w| w == b"\r\n").map_or(rows.len(), |i| from + i + 2);
		[RESET, &rows[cut..], &tail].concat()
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn numbered(n: usize) -> Vec<u8> {
		(0..n).map(|i| format!("line {i}")).collect::<Vec<_>>().join("\r\n").into_bytes()
	}

	#[test]
	fn snapshot_reproduces_text_and_scrollback() {
		let mut src = Screen::new(24, 80);
		src.feed(&numbered(12_000));
		let mut dst = vt100::Parser::new(nz(24), nz(80), SCROLLBACK);
		dst.process(&src.snapshot());

		assert_eq!(dst.screen().contents(), src.parser.screen().contents());
		assert_eq!(dst.screen().contents_formatted(), src.parser.screen().contents_formatted());
		assert_eq!(dst.screen().scrollback_len(), SCROLLBACK);
		dst.screen_mut().set_scrollback(usize::MAX);
		let top = format!("line {}", 12_000 - SCROLLBACK - 24);
		assert_eq!(dst.screen().rows(0, 80).next().unwrap(), top);
	}

	#[test]
	fn snapshot_restores_cursor_and_modes() {
		let mut src = Screen::new(24, 80);
		src.feed(b"\x1b]0;a title\x07hello\x1b[?25l\x1b[?1000h\x1b[?2004h\x1b[6;11H");
		let mut dst = Screen::new(24, 80);
		dst.feed(&src.snapshot());

		let s = dst.parser.screen();
		assert!(s.hide_cursor());
		assert_eq!(s.mouse_protocol_mode(), vt100::MouseProtocolMode::PressRelease);
		assert!(s.bracketed_paste());
		assert_eq!(s.cursor_position(), (5, 10));
		assert_eq!(s.contents(), "hello");
		assert_eq!(dst.parser.callbacks().0, b"a title");
	}

	#[test]
	fn a_coloured_full_history_is_capped_and_keeps_the_newest_rows() {
		let mut src = Screen::new(50, 200);
		for line in 0..6_000 {
			let mut row = String::new();
			for col in 0..200 {
				let (fg, bg) = ((line + col) % 256, (col * 7 + line) % 256);
				row.push_str(&format!("\x1b[38;5;{fg}m\x1b[48;5;{bg}m{}", col % 10));
			}
			src.feed(format!("{row}\x1b[0m\r\n").as_bytes());
		}
		src.feed(b"\x1b[38;5;9mprompt> \x1b[?25l");
		let snapshot = src.snapshot();
		assert!(snapshot.len() <= SNAPSHOT_MAX, "{} bytes", snapshot.len());
		assert!(snapshot.starts_with(b"\x1b[0m"));

		let mut dst = vt100::Parser::new(nz(50), nz(200), SCROLLBACK);
		dst.process(&snapshot);
		let s = src.parser.screen_mut();
		assert_eq!(dst.screen().contents_formatted(), s.contents_formatted());
		assert_eq!(dst.screen().cursor_position(), s.cursor_position());
		assert!(dst.screen().hide_cursor());
		// The row just above the screen, the newest of the history.
		s.set_scrollback(1);
		dst.screen_mut().set_scrollback(1);
		assert_eq!(dst.screen().rows(0, 200).next(), s.rows(0, 200).next());
	}

	#[test]
	fn snapshot_of_alternate_screen_stays_on_it() {
		let mut src = Screen::new(24, 80);
		src.feed(b"main\r\n\x1b[?1049h\x1b[3;5Halt text");
		let mut dst = vt100::Parser::new(nz(24), nz(80), SCROLLBACK);
		dst.process(&src.snapshot());

		assert!(dst.screen().alternate_screen());
		assert_eq!(dst.screen().contents_formatted(), src.parser.screen().contents_formatted());
		assert_eq!(dst.screen().cursor_position(), (2, 12));
	}
}
