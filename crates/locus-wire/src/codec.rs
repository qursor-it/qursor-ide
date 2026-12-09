//! A logical message (a JSON message, or a terminal frame of
//! `qursor-core::protocol::frame`) can be longer than one Noise message: a
//! snapshot chunk is 64 KiB. It is cut into pieces, each `more u8 | bytes`,
//! with `more = 1` on every piece but the last. The receiver joins them under a
//! cap and refuses anything bigger. **Any error poisons the joiner**: the rest
//! of a refused message must never be read as a new one, so the connection
//! closes.

use crate::noise::MAX_PLAINTEXT;

const PIECE: usize = MAX_PLAINTEXT - 1;

/// The first byte of a logical message that is JSON. Terminal frames start
/// with their opcode, 1 to 6.
pub const JSON: u8 = 0;

/// The host's limit for the phone's first message (`auth` or `redeem`).
pub const MAX_FIRST: usize = 4 * 1024;
/// The host's limit for any later message from the phone; past it the host
/// closes the session.
pub const MAX_FROM_PHONE: usize = 256 * 1024;
/// The longest device or host name, in characters.
pub const MAX_NAME: usize = 64;

pub fn json(text: &str) -> Vec<u8> {
	let mut m = Vec::with_capacity(text.len() + 1);
	m.push(JSON);
	m.extend_from_slice(text.as_bytes());
	m
}

pub fn split(message: &[u8]) -> Vec<Vec<u8>> {
	let chunks: Vec<&[u8]> =
		if message.is_empty() { vec![&[][..]] } else { message.chunks(PIECE).collect() };
	let last = chunks.len() - 1;
	chunks
		.into_iter()
		.enumerate()
		.map(|(i, c)| {
			let mut p = Vec::with_capacity(c.len() + 1);
			p.push(u8::from(i != last));
			p.extend_from_slice(c);
			p
		})
		.collect()
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum JoinError {
	#[error("empty piece")]
	Empty,
	#[error("bad continuation byte")]
	BadFlag,
	#[error("message over {0} bytes")]
	TooBig(usize),
	#[error("an earlier piece was refused")]
	Poisoned,
}

pub struct Joiner {
	cap: usize,
	buf: Vec<u8>,
	poisoned: bool,
}

impl Joiner {
	pub fn new(cap: usize) -> Joiner {
		Joiner { cap, buf: Vec::new(), poisoned: false }
	}

	/// Adds a piece; returns the message once its last piece arrives. After an
	/// error, every later call fails with `Poisoned`.
	pub fn push(&mut self, piece: &[u8]) -> Result<Option<Vec<u8>>, JoinError> {
		let out = self.join(piece);
		if out.is_err() {
			self.poisoned = true;
			self.buf = Vec::new();
		}
		out
	}

	fn join(&mut self, piece: &[u8]) -> Result<Option<Vec<u8>>, JoinError> {
		if self.poisoned {
			return Err(JoinError::Poisoned);
		}
		let [flag, bytes @ ..] = piece else {
			return Err(JoinError::Empty);
		};
		if *flag > 1 {
			return Err(JoinError::BadFlag);
		}
		if self.buf.len() + bytes.len() > self.cap {
			return Err(JoinError::TooBig(self.cap));
		}
		self.buf.extend_from_slice(bytes);
		Ok((*flag == 0).then(|| std::mem::take(&mut self.buf)))
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_long_message_is_split_and_joined_again() {
		let msg: Vec<u8> = (0..150_000u32).map(|i| i as u8).collect();
		let pieces = split(&msg);
		assert_eq!(pieces.len(), 3);
		assert!(pieces.iter().all(|p| p.len() <= MAX_PLAINTEXT));
		let mut j = Joiner::new(1 << 20);
		let got: Vec<_> = pieces.iter().map(|p| j.push(p).unwrap()).collect();
		assert_eq!(got[..2], [None, None]);
		assert_eq!(got[2].as_deref(), Some(&msg[..]));
	}

	#[test]
	fn a_short_message_is_one_piece() {
		let m = json("{}");
		let pieces = split(&m);
		assert_eq!(pieces, vec![vec![0, JSON, b'{', b'}']]);
		assert_eq!(Joiner::new(10).push(&pieces[0]).unwrap(), Some(m));
	}

	#[test]
	fn the_rest_of_a_refused_message_is_never_a_new_message() {
		let mut j = Joiner::new(10);
		assert_eq!(j.push(&[1; 9]), Ok(None));
		assert_eq!(j.push(&[1; 9]), Err(JoinError::TooBig(10)));
		assert_eq!(j.push(&[0, 9]), Err(JoinError::Poisoned));
	}

	#[test]
	fn edge_sizes_round_trip() {
		for len in [0, PIECE - 1, PIECE, PIECE + 1, 2 * PIECE] {
			let msg = vec![3u8; len];
			let pieces = split(&msg);
			assert_eq!(pieces.len(), len.div_ceil(PIECE).max(1), "{len}");
			let mut j = Joiner::new(1 << 20);
			let out: Vec<_> = pieces.iter().filter_map(|p| j.push(p).unwrap()).collect();
			assert_eq!(out, vec![msg], "{len}");
		}
	}

	#[test]
	fn the_joiner_refuses_over_its_cap_and_bad_pieces() {
		let pieces = split(&[7; 100]);
		assert_eq!(Joiner::new(50).push(&pieces[0]), Err(JoinError::TooBig(50)));
		assert_eq!(Joiner::new(50).push(&[]), Err(JoinError::Empty));
		assert_eq!(Joiner::new(50).push(&[2, 1]), Err(JoinError::BadFlag));
	}
}
