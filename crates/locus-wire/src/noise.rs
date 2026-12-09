//! Noise NK to the host's static key (ADR-0140 §2). The phone knows the host's
//! key from the offer; the host learns who the phone is from the signed first
//! message (see `proof`), not from Noise. One WebSocket message is one Noise
//! message.
//!
//! **Both handshake payloads are empty**, and the host refuses one that is not:
//! NK's first payload can be replayed and has no forward secrecy. The proof is
//! the first transport message.

use snow::{Builder, HandshakeState};

pub const PATTERN: &str = "Noise_NK_25519_ChaChaPoly_SHA256";
/// The most a Noise message holds, and the most plaintext in one.
pub const MAX_MESSAGE: usize = 65_535;
pub const MAX_PLAINTEXT: usize = MAX_MESSAGE - 16;

/// Binds the handshake to this protocol and this host.
pub fn prologue(host_id: &str) -> Vec<u8> {
	let mut p = b"qursor-locus/1\0".to_vec();
	p.extend_from_slice(host_id.as_bytes());
	p
}

/// A new host static key pair: `(private, public)`, 32 bytes each.
pub fn generate_keypair() -> Result<([u8; 32], [u8; 32]), snow::Error> {
	let kp = Builder::new(PATTERN.parse()?).generate_keypair()?;
	let private = kp.private.as_slice().try_into().map_err(|_| snow::Error::Input)?;
	let public = kp.public.as_slice().try_into().map_err(|_| snow::Error::Input)?;
	Ok((private, public))
}

pub fn initiator(host_id: &str, host_public: &[u8; 32]) -> Result<HandshakeState, snow::Error> {
	Builder::new(PATTERN.parse()?)
		.prologue(&prologue(host_id))?
		.remote_public_key(host_public)?
		.build_initiator()
}

pub fn responder(host_id: &str, host_private: &[u8; 32]) -> Result<HandshakeState, snow::Error> {
	Builder::new(PATTERN.parse()?)
		.prologue(&prologue(host_id))?
		.local_private_key(host_private)?
		.build_responder()
}

#[cfg(test)]
mod tests {
	use super::*;

	/// Runs the two NK messages; returns both transports and both handshake hashes.
	fn handshake(
		phone_host_id: &str,
		phone_host_key: &[u8; 32],
		host_private: &[u8; 32],
	) -> Result<(Vec<u8>, Vec<u8>, snow::TransportState, snow::TransportState), snow::Error> {
		let mut phone = initiator(phone_host_id, phone_host_key)?;
		let mut host = responder("h1", host_private)?;
		let mut buf = [0u8; MAX_MESSAGE];
		let mut out = [0u8; MAX_MESSAGE];
		let n = phone.write_message(&[], &mut buf)?;
		host.read_message(&buf[..n], &mut out)?;
		let n = host.write_message(&[], &mut buf)?;
		phone.read_message(&buf[..n], &mut out)?;
		let (hp, hh) = (phone.get_handshake_hash().to_vec(), host.get_handshake_hash().to_vec());
		Ok((hp, hh, phone.into_transport_mode()?, host.into_transport_mode()?))
	}

	#[test]
	fn nk_carries_a_message_and_both_sides_share_the_hash() {
		let (private, public) = generate_keypair().unwrap();
		let (hp, hh, mut phone, mut host) = handshake("h1", &public, &private).unwrap();
		assert_eq!(hp, hh);
		let mut buf = [0u8; MAX_MESSAGE];
		let mut out = [0u8; MAX_MESSAGE];
		let n = phone.write_message(b"hello", &mut buf).unwrap();
		let m = host.read_message(&buf[..n], &mut out).unwrap();
		assert_eq!(&out[..m], b"hello");
	}

	#[test]
	fn nk_fails_on_another_host_key_or_host_id() {
		let (private, _) = generate_keypair().unwrap();
		let (_, other) = generate_keypair().unwrap();
		assert!(handshake("h1", &other, &private).is_err());
		let (private, public) = generate_keypair().unwrap();
		assert!(handshake("h2", &public, &private).is_err());
	}
}
