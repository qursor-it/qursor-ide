//! The pairing offer the desk shows as a QR code (ADR-0140 §3):
//! `locus://pair?code=<base64url JSON>`. A query parameter, not a fragment, as
//! Orca does (`src/shared/remote-runtime/pairing/pairing.ts`): Android camera
//! intents keep it more reliably. Unknown fields are ignored, so a later
//! version can add a relay without breaking older phones.

use base64::engine::general_purpose::URL_SAFE_NO_PAD as B64;
use base64::Engine;
use serde::{Deserialize, Serialize};

pub const VERSION: u8 = 1;
const PREFIX: &str = "locus://pair?code=";
/// A QR code at a scannable density holds about this much.
const MAX_URL: usize = 2048;
const MAX_NAME: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Offer {
	pub v: u8,
	pub host_id: String,
	pub host_name: String,
	/// The host's Noise static public key, 32 bytes, base64url.
	pub host_key: String,
	/// 32 random bytes, base64url. Used once, within 10 minutes.
	pub ticket: String,
	/// `ws://` or `wss://` URLs, tried in order.
	pub endpoints: Vec<String>,
	/// Unix seconds.
	pub expires_at: i64,
}

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum OfferError {
	#[error("not a Locus pairing link")]
	NotAnOffer,
	#[error("the pairing link is too long")]
	TooLong,
	#[error("this pairing link needs a newer Locus (version {0})")]
	Version(u8),
	#[error("the pairing link is damaged")]
	Malformed,
}

impl Offer {
	pub fn to_url(&self) -> String {
		// Cannot fail: strings, numbers and a list of strings.
		let json = serde_json::to_vec(self).unwrap_or_default();
		format!("{PREFIX}{}", B64.encode(json))
	}

	/// Parses an untrusted link. The expiry is not checked here (this crate has
	/// no clock): the phone checks it, and the host compares the ticket in
	/// constant time.
	pub fn from_url(url: &str) -> Result<Offer, OfferError> {
		if url.len() > MAX_URL {
			return Err(OfferError::TooLong);
		}
		let code = url.strip_prefix(PREFIX).ok_or(OfferError::NotAnOffer)?;
		let json = B64.decode(code).map_err(|_| OfferError::Malformed)?;
		let offer: Offer = serde_json::from_slice(&json).map_err(|_| OfferError::Malformed)?;
		if offer.v != VERSION {
			return Err(OfferError::Version(offer.v));
		}
		let ws = |e: &String| e.starts_with("ws://") || e.starts_with("wss://");
		if offer.host_key_bytes().is_none()
			|| offer.ticket_bytes().is_none()
			|| offer.endpoints.is_empty()
			|| !offer.endpoints.iter().all(ws)
			|| offer.host_name.chars().count() > MAX_NAME
		{
			return Err(OfferError::Malformed);
		}
		Ok(offer)
	}

	pub fn host_key_bytes(&self) -> Option<[u8; 32]> {
		B64.decode(&self.host_key).ok()?.try_into().ok()
	}

	pub fn ticket_bytes(&self) -> Option<[u8; 32]> {
		B64.decode(&self.ticket).ok()?.try_into().ok()
	}
}

pub fn b64(bytes: &[u8]) -> String {
	B64.encode(bytes)
}

#[cfg(test)]
mod tests {
	use super::*;

	fn offer() -> Offer {
		Offer {
			v: VERSION,
			host_id: "h1".into(),
			host_name: "vps".into(),
			host_key: b64(&[1; 32]),
			ticket: b64(&[2; 32]),
			endpoints: vec!["ws://100.64.0.7:6768/locus/1".into()],
			expires_at: 1_700_000_600,
		}
	}

	#[test]
	fn an_offer_round_trips_as_a_locus_url() {
		let url = offer().to_url();
		assert!(url.starts_with("locus://pair?code="));
		assert_eq!(Offer::from_url(&url).unwrap(), offer());
	}

	#[test]
	fn unknown_fields_are_ignored() {
		let mut v = serde_json::to_value(offer()).unwrap();
		v["relay"] = "wss://r.example".into();
		let url = format!("{PREFIX}{}", B64.encode(v.to_string()));
		assert_eq!(Offer::from_url(&url).unwrap(), offer());
	}

	#[test]
	fn a_bad_offer_is_refused() {
		let mut o = offer();
		o.v = 2;
		assert_eq!(Offer::from_url(&o.to_url()), Err(OfferError::Version(2)));
		let mut o = offer();
		o.host_key = b64(&[1; 31]);
		assert_eq!(Offer::from_url(&o.to_url()), Err(OfferError::Malformed));
		let mut o = offer();
		o.endpoints = vec!["http://x".into()];
		assert_eq!(Offer::from_url(&o.to_url()), Err(OfferError::Malformed));
		let mut o = offer();
		o.host_name = "x".repeat(65);
		assert_eq!(Offer::from_url(&o.to_url()), Err(OfferError::Malformed));
		let mut o = offer();
		o.endpoints.clear();
		assert_eq!(Offer::from_url(&o.to_url()), Err(OfferError::Malformed));
		assert_eq!(Offer::from_url("https://x"), Err(OfferError::NotAnOffer));
		assert_eq!(
			Offer::from_url(&format!("{PREFIX}{}", "A".repeat(MAX_URL))),
			Err(OfferError::TooLong)
		);
	}
}
