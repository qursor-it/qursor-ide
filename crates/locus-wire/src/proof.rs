//! A device signs with its keys (ADR-0140 §4, ADR-0139 §5-6). Every signature
//! binds the Noise handshake hash, so one made on one connection is worthless on
//! another, and names its purpose, as Orca's device proof does
//! (`src/shared/remote-runtime/device-key-proof.ts`), so one made for one
//! purpose is refused for another. A lease or a confirmation also binds the
//! host's nonce and, for a confirmation, the summary the human saw.
//!
//! ECDSA P-256 with SHA-256; signatures raw `r || s` (64 bytes), what the
//! Android Keystore gives after converting its DER signature. High-S
//! signatures are accepted on purpose: the Keystore does not normalise S, and
//! malleability does no harm when each signature is bound to one handshake.
//! Never use signature bytes as an identifier.

use p256::ecdsa::signature::{Signer, Verifier};
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Purpose {
	/// Each connection of a paired device, with its connection key.
	Auth,
	/// Redeeming an offer, with the connection key.
	Redeem,
	/// Redeeming an offer, with the per-use key.
	RegisterUse,
	/// Opening the input lease, with the per-use key; data is the host's nonce.
	Lease,
	/// A confirmation, with the per-use key; data is the nonce and the summary.
	Confirm,
}

impl Purpose {
	fn name(self) -> &'static str {
		match self {
			Purpose::Auth => "auth",
			Purpose::Redeem => "redeem",
			Purpose::RegisterUse => "register-use",
			Purpose::Lease => "lease",
			Purpose::Confirm => "confirm",
		}
	}
}

/// `"qursor-locus-proof/1\0" purpose "\0" hash, then each data part as a
/// 4-byte big-endian length and its bytes`, so parts cannot run into each other.
pub fn message(purpose: Purpose, handshake_hash: &[u8], data: &[&[u8]]) -> Vec<u8> {
	let mut m = b"qursor-locus-proof/1\0".to_vec();
	m.extend_from_slice(purpose.name().as_bytes());
	m.push(0);
	m.extend_from_slice(handshake_hash);
	for part in data {
		m.extend_from_slice(&(part.len() as u32).to_be_bytes());
		m.extend_from_slice(part);
	}
	m
}

pub fn sign(key: &SigningKey, purpose: Purpose, handshake_hash: &[u8], data: &[&[u8]]) -> [u8; 64] {
	let sig: Signature = key.sign(&message(purpose, handshake_hash, data));
	sig.to_bytes().into()
}

/// True only for a valid signature by `public_sec1` over this purpose, hash and data.
pub fn verify(
	public_sec1: &[u8],
	purpose: Purpose,
	handshake_hash: &[u8],
	data: &[&[u8]],
	sig: &[u8],
) -> bool {
	let (Ok(key), Ok(sig)) =
		(VerifyingKey::from_sec1_bytes(public_sec1), Signature::from_slice(sig))
	else {
		return false;
	};
	key.verify(&message(purpose, handshake_hash, data), &sig).is_ok()
}

/// A public key in its one stored form, SEC1 uncompressed (65 bytes), whatever
/// encoding the phone sent: one key is one device. `None` when it is not a key.
pub fn normalise(public_sec1: &[u8]) -> Option<Vec<u8>> {
	let key = VerifyingKey::from_sec1_bytes(public_sec1).ok()?;
	Some(key.to_sec1_point(false).as_bytes().to_vec())
}

/// What the desk and the phone both show for a key, to compare at Allow:
/// `SHA256:` and the unpadded base64 of the digest of its stored form.
pub fn fingerprint(public_sec1: &[u8]) -> String {
	use base64::Engine as _;
	use sha2::Digest as _;
	let stored = normalise(public_sec1).unwrap_or_else(|| public_sec1.to_vec());
	let digest = sha2::Sha256::digest(&stored);
	format!("SHA256:{}", base64::engine::general_purpose::STANDARD_NO_PAD.encode(digest))
}

/// A key's SEC1 uncompressed bytes, as stored by the host.
pub fn public_sec1(key: &SigningKey) -> Vec<u8> {
	key.verifying_key().to_sec1_point(false).as_bytes().to_vec()
}

#[cfg(test)]
mod tests {
	use super::*;

	const ALL: [Purpose; 5] =
		[Purpose::Auth, Purpose::Redeem, Purpose::RegisterUse, Purpose::Lease, Purpose::Confirm];

	fn key(b: u8) -> SigningKey {
		SigningKey::from_slice(&[b; 32]).unwrap()
	}

	#[test]
	fn a_proof_is_bound_to_its_purpose_its_hash_its_data_and_its_key() {
		let k = key(7);
		let pk = public_sec1(&k);
		assert_eq!(pk.len(), 65);
		let sig = sign(&k, Purpose::Auth, &[1; 32], &[]);
		assert!(verify(&pk, Purpose::Auth, &[1; 32], &[], &sig));
		for p in ALL.into_iter().filter(|p| *p != Purpose::Auth) {
			assert!(!verify(&pk, p, &[1; 32], &[], &sig), "{p:?}");
		}
		assert!(!verify(&pk, Purpose::Auth, &[2; 32], &[], &sig));
		assert!(!verify(&public_sec1(&key(8)), Purpose::Auth, &[1; 32], &[], &sig));
		assert!(!verify(&pk, Purpose::Auth, &[1; 32], &[], &sig[..63]));
		assert!(!verify(&[4; 65], Purpose::Auth, &[1; 32], &[], &sig));
	}

	#[test]
	fn a_confirmation_binds_its_nonce_and_summary_as_separate_parts() {
		let k = key(7);
		let pk = public_sec1(&k);
		let sig = sign(&k, Purpose::Confirm, &[1; 32], &[b"n1", b"End session"]);
		assert!(verify(&pk, Purpose::Confirm, &[1; 32], &[b"n1", b"End session"], &sig));
		assert!(!verify(&pk, Purpose::Confirm, &[1; 32], &[b"n1E", b"nd session"], &sig));
		assert!(!verify(&pk, Purpose::Confirm, &[1; 32], &[b"n2", b"End session"], &sig));
	}

	#[test]
	fn a_compressed_key_is_stored_uncompressed() {
		let k = key(7);
		let compressed = k.verifying_key().to_sec1_point(true).as_bytes().to_vec();
		assert_eq!(compressed.len(), 33);
		assert_eq!(normalise(&compressed), Some(public_sec1(&k)));
		assert_eq!(normalise(&[4; 65]), None);
	}
}
