//! The Keystore keys behind a strong biometric (ADR-0149): the Kotlin
//! `KeystorePlugin` holds them; Rust only asks it to sign. The encodings it
//! speaks (SPKI public keys, DER signatures) are turned into what the proofs
//! carry here, where a test can reach them.

use p256::ecdsa::{Signature, VerifyingKey};
use p256::pkcs8::DecodePublicKey;

/// The plugin's reject codes that `phone` acts on.
pub const LOCKED: &str = "locked";
pub const INVALIDATED: &str = "invalidated";

/// A Keystore signature (ASN.1 DER) as the 64-byte `r‖s` a proof carries.
pub fn raw_sig(der: &[u8]) -> Result<[u8; 64], String> {
	let sig = Signature::from_der(der).map_err(|e| format!("not a P-256 signature: {e}"))?;
	Ok(sig.to_bytes().into())
}

/// A Keystore public key (X.509 SPKI DER) as an uncompressed SEC1 point.
pub fn sec1(spki: &[u8]) -> Result<Vec<u8>, String> {
	let key =
		VerifyingKey::from_public_key_der(spki).map_err(|e| format!("not a P-256 key: {e}"))?;
	Ok(key.to_sec1_point(false).as_bytes().to_vec())
}

#[cfg(target_os = "android")]
pub use android::{init, unlock, Unlocked};

#[cfg(target_os = "android")]
mod android {
	use std::sync::Arc;

	use base64::engine::general_purpose::STANDARD as B64;
	use base64::Engine;
	use locus_client::Signer;
	use serde::Deserialize;
	use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
	use tauri::{Manager, Wry};

	use super::{raw_sig, sec1};

	/// What a successful `unlock` gives: both public keys, and whether they
	/// are new (every host then pairs again).
	pub struct Unlocked {
		pub conn: Box<dyn Signer>,
		pub per_use: Box<dyn Signer>,
		pub created: bool,
	}

	struct Handle(PluginHandle<Wry>);

	pub fn init() -> TauriPlugin<Wry> {
		Builder::new("keystore")
			.setup(|app, api| {
				let handle =
					api.register_android_plugin("it.qursor.locus.mobile", "KeystorePlugin")?;
				app.manage(Arc::new(Handle(handle)));
				Ok(())
			})
			.build()
	}

	#[derive(Deserialize)]
	#[serde(rename_all = "camelCase")]
	struct Keys {
		conn: String,
		per_use: String,
		created: bool,
	}

	/// The check when Locus opens (ADR-0149 §3).
	pub async fn unlock(app: &tauri::AppHandle<Wry>) -> Result<Unlocked, String> {
		let handle = app.state::<Arc<Handle>>().inner().clone();
		let keys: Keys = handle
			.0
			.run_mobile_plugin_async("unlock", serde_json::json!({"reason": "Unlock Locus"}))
			.await
			.map_err(code)?;
		let public = |b64: &str| sec1(&B64.decode(b64).map_err(|e| e.to_string())?);
		Ok(Unlocked {
			conn: Box::new(KeystoreSigner {
				handle: handle.clone(),
				key: "conn",
				public: public(&keys.conn)?,
			}),
			per_use: Box::new(KeystoreSigner {
				handle,
				key: "use",
				public: public(&keys.per_use)?,
			}),
			created: keys.created,
		})
	}

	/// The plugin's reject code; `failed` keeps the plugin's message after it.
	fn code(e: tauri::plugin::mobile::PluginInvokeError) -> String {
		match e {
			tauri::plugin::mobile::PluginInvokeError::InvokeRejected(r) => {
				match (r.code.as_deref(), r.message) {
					(Some(code), _) if code != "failed" => code.to_string(),
					(_, Some(message)) => format!("failed: {message}"),
					_ => "failed".into(),
				}
			}
			other => format!("failed: {other}"),
		}
	}

	struct KeystoreSigner {
		handle: Arc<Handle>,
		key: &'static str,
		public: Vec<u8>,
	}

	#[derive(Deserialize)]
	struct Signed {
		sig: String,
	}

	#[async_trait::async_trait]
	impl Signer for KeystoreSigner {
		fn public_sec1(&self) -> Vec<u8> {
			self.public.clone()
		}

		async fn sign(&self, message: &[u8]) -> Result<[u8; 64], String> {
			let reason =
				if self.key == "use" { "Confirm with your fingerprint" } else { "Sign in" };
			let signed: Signed = self
				.handle
				.0
				.run_mobile_plugin_async(
					"sign",
					serde_json::json!({"key": self.key, "message": B64.encode(message), "reason": reason}),
				)
				.await
				.map_err(code)?;
			raw_sig(&B64.decode(signed.sig).map_err(|e| e.to_string())?)
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use locus_client::locus_wire::proof;
	use p256::ecdsa::signature::Signer as _;
	use p256::ecdsa::SigningKey;
	use p256::pkcs8::EncodePublicKey;

	fn key() -> SigningKey {
		SigningKey::from_slice(&[7u8; 32]).unwrap()
	}

	#[test]
	fn a_der_signature_verifies_as_a_proof() {
		let message = proof::message(proof::Purpose::Confirm, &[1; 32], &[b"nonce", b"summary"]);
		let sig: Signature = key().sign(&message);
		let raw = raw_sig(sig.to_der().as_bytes()).unwrap();
		let public = proof::public_sec1(&key());
		let data: [&[u8]; 2] = [b"nonce", b"summary"];
		assert!(proof::verify(&public, proof::Purpose::Confirm, &[1; 32], &data, &raw));
	}

	#[test]
	fn a_short_r_and_a_padded_r_both_read() {
		// r = 1 (one byte), s = 0x80.. (a leading zero pads the high bit).
		let mut der = vec![0x30, 0x26, 0x02, 0x01, 0x01, 0x02, 0x21, 0x00, 0x80];
		der.extend_from_slice(&[0x11; 31]);
		let raw = raw_sig(&der).unwrap();
		assert_eq!(raw[31], 1);
		assert!(raw[..31].iter().all(|b| *b == 0));
		assert_eq!(raw[32], 0x80);
	}

	#[test]
	fn garbage_and_trailing_bytes_are_refused() {
		assert!(raw_sig(b"nope").is_err());
		let sig: Signature = key().sign(b"m");
		let mut der = sig.to_der().as_bytes().to_vec();
		der.push(0);
		assert!(raw_sig(&der).is_err());
		assert!(sec1(b"nope").is_err());
	}

	#[test]
	fn an_spki_key_is_the_proofs_sec1_point() {
		let spki = key().verifying_key().to_public_key_der().unwrap();
		assert_eq!(sec1(spki.as_bytes()).unwrap(), proof::public_sec1(&key()));
	}
}
