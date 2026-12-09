//! Pairing (ADR-0140 §3): the desk makes an offer, shown as a QR code; a phone
//! redeems its ticket once; the desk sees the device and allows it or not. Held
//! in memory only: an offer never outlives the core, its 10 minutes, or the
//! desk connection that made it.

use std::collections::HashMap;
use std::sync::{Arc, Weak};
use std::time::{Duration, Instant};

use locus_wire::offer::{b64, Offer, VERSION};
use locus_wire::scopes::{Scope, Scopes};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use tokio::sync::oneshot;

use super::super::client::Client;
use super::super::{blocking, parse, Shared};
use super::Phone;
use crate::error::{AppError, AppResult};
use crate::protocol::messages::ClientType;
use crate::protocol::messages::ServerMsg;
use crate::services::event_sink::{CoreEvent, PhonePairRequest, PhonePaired};
use crate::services::phones::{self, Device, NewDevice, Role};

/// ADR-0140 §3, as Orca's `pairing-offer-expiry.ts`.
pub(super) const OFFER_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_NAME: usize = 64;
/// Open offers per desk connection: a dialog shows one.
const MAX_OFFERS_PER_DESK: usize = 8;

/// The desk's yes: the new device, its session already registered so a revoke
/// or a closed listener reaches it from the first moment.
pub(super) type Allowed = (Device, Arc<super::Session>);

pub(super) struct Offers(HashMap<String, Pending>);

struct Pending {
	ticket_hash: [u8; 32],
	role: Role,
	scopes: Scopes,
	expires: Instant,
	desk: Weak<Client>,
	claim: Option<Claim>,
}

struct Claim {
	name: String,
	conn_key: Vec<u8>,
	use_key: Vec<u8>,
	/// The desk's decision: the new device, or `None` for no.
	decide: oneshot::Sender<Option<Allowed>>,
}

impl Offers {
	pub(super) fn new() -> Offers {
		Offers(HashMap::new())
	}

	fn sweep(&mut self) {
		let now = Instant::now();
		self.0.retain(|_, p| p.expires > now && p.desk.strong_count() > 0);
	}
}

/// What a phone's redeem asked for.
pub(super) struct Redeem {
	pub(super) ticket: [u8; 32],
	pub(super) name: String,
	pub(super) conn_key: Vec<u8>,
	pub(super) use_key: Vec<u8>,
}

/// Why a redeem is refused before the desk sees it.
pub(super) enum NotClaimed {
	/// No such open offer: unknown, used, expired, cancelled.
	Offer,
	/// The name is empty or too long.
	Name,
}

/// Control characters and the format characters that reorder or hide text.
fn hidden(c: char) -> bool {
	c.is_control()
		|| matches!(c, '\u{061C}' | '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
}

impl Phone {
	/// Claims the offer of `ticket` and tells its desk. Returns the decision to
	/// wait for, and until when.
	pub(super) fn claim(
		&self,
		r: Redeem,
	) -> Result<(oneshot::Receiver<Option<Allowed>>, Instant, String), NotClaimed> {
		let name = r.name.trim().to_string();
		// No control or bidi characters: the name sits beside the fingerprint the
		// human compares, and must not be able to fake or reorder it.
		if name.is_empty() || name.chars().count() > MAX_NAME || name.chars().any(hidden) {
			return Err(NotClaimed::Name);
		}
		let hash: [u8; 32] = Sha256::digest(r.ticket).into();
		let mut offers = self.offers.lock();
		offers.sweep();
		// A hash of 32 random bytes: comparing it leaks nothing about the ticket.
		let Some((id, pending)) = offers.0.iter_mut().find(|(_, p)| p.ticket_hash == hash) else {
			return Err(NotClaimed::Offer);
		};
		if pending.claim.is_some() {
			return Err(NotClaimed::Offer);
		}
		let Some(desk) = pending.desk.upgrade() else { return Err(NotClaimed::Offer) };
		let (decide, decision) = oneshot::channel();
		let fingerprint = phones::fingerprint(&r.conn_key);
		pending.claim =
			Some(Claim { name: name.clone(), conn_key: r.conn_key, use_key: r.use_key, decide });
		let event = PhonePairRequest { offer_id: id.clone(), device_name: name, fingerprint };
		desk.reply(&ServerMsg::Event(CoreEvent::PhonePairRequest(event)));
		Ok((decision, pending.expires, id.clone()))
	}

	/// The phone left before the desk decided: the offer is spent.
	pub(super) fn withdraw(&self, offer_id: &str) {
		self.offers.lock().0.remove(offer_id);
	}

	/// Every offer ends, and a phone waiting on one is refused: the listener closed.
	pub(super) fn end_offers(&self) {
		self.offers.lock().0.clear();
	}

	/// The desk connection that made these offers is gone; so are they.
	pub(crate) fn end_offers_of(&self, desk: &Arc<Client>) {
		let gone = Arc::downgrade(desk);
		self.offers.lock().0.retain(|_, p| !p.desk.ptr_eq(&gone));
	}
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfferParams {
	role: Role,
	scopes: Scopes,
	host_name: String,
	endpoints: Vec<String>,
	/// A teammate's device types as the owner's user: a separate, warned choice
	/// (ADR-0139 §2, §9).
	#[serde(default)]
	teammate_input: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OfferIdParams {
	offer_id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct AllowParams {
	offer_id: String,
	allow: bool,
}

fn not_yours() -> AppError {
	AppError::Unauthenticated("this pairing code belongs to another window".into())
}

impl Shared {
	/// `phone.offer`: a pairing code for one phone, valid 10 minutes.
	pub(super) fn phone_offer(&self, desk: &Arc<Client>, params: Value) -> AppResult<Value> {
		let p: OfferParams = parse(params)?;
		if self.phone.listener.lock().is_none() {
			return Err(AppError::InvalidInput("open the phone listener first".into()));
		}
		if p.scopes == Scopes::NONE {
			return Err(AppError::InvalidInput("a phone needs at least one scope".into()));
		}
		if p.role == Role::Teammate && p.scopes.has(Scope::Input) && !p.teammate_input {
			return Err(AppError::InvalidInput(
				"typing for a teammate's phone is a separate choice: it runs as this server's user"
					.into(),
			));
		}
		// The host's cap (ADR-0139 §2) bounds what a phone may be given.
		let db = self.core.db.clone();
		let cap = db.read(phones::cap)?;
		if p.scopes.capped(cap) != p.scopes {
			return Err(AppError::InvalidInput("these scopes are above this server's cap".into()));
		}
		let (_, public) = self.phone.key()?;
		let mut ticket = [0u8; 32];
		getrandom::fill(&mut ticket).map_err(|e| AppError::Io(e.to_string()))?;
		let expires_at = chrono::Utc::now().timestamp() + OFFER_TTL.as_secs() as i64;
		let offer = Offer {
			v: VERSION,
			host_id: self.host_id.clone(),
			host_name: p.host_name,
			host_key: b64(&public),
			ticket: b64(&ticket),
			endpoints: p.endpoints,
			expires_at,
		};
		let url = offer.to_url();
		// The phone's own check, so the desk never shows a code no phone can read.
		Offer::from_url(&url).map_err(|e| AppError::InvalidInput(e.to_string()))?;
		let offer_id = uuid::Uuid::new_v4().to_string();
		let pending = Pending {
			ticket_hash: Sha256::digest(ticket).into(),
			role: p.role,
			scopes: p.scopes,
			expires: Instant::now() + OFFER_TTL,
			desk: Arc::downgrade(desk),
			claim: None,
		};
		let mut offers = self.phone.offers.lock();
		offers.sweep();
		let gone = Arc::downgrade(desk);
		if offers.0.values().filter(|o| o.desk.ptr_eq(&gone)).count() >= MAX_OFFERS_PER_DESK {
			return Err(AppError::Conflict("too many open pairing codes".into()));
		}
		offers.0.insert(offer_id.clone(), pending);
		Ok(json!({ "offerId": offer_id, "url": url, "expiresAt": expires_at }))
	}

	/// `phone.cancelOffer`: the code stops working; a phone waiting is refused.
	pub(super) fn phone_cancel_offer(&self, desk: &Arc<Client>, params: Value) -> AppResult<Value> {
		let p: OfferIdParams = parse(params)?;
		let mut offers = self.phone.offers.lock();
		if offers.0.get(&p.offer_id).is_some_and(|o| !o.desk.ptr_eq(&Arc::downgrade(desk))) {
			return Err(not_yours());
		}
		if let Some(pending) = offers.0.remove(&p.offer_id) {
			if let Some(claim) = pending.claim {
				let _ = claim.decide.send(None);
			}
		}
		Ok(Value::Null)
	}

	/// `phone.allow {offerId, allow}`: the human's decision on the device a phone
	/// presented. The offer is spent either way.
	pub(super) async fn phone_allow(&self, desk: &Arc<Client>, params: Value) -> AppResult<Value> {
		let p: AllowParams = parse(params)?;
		let pending = {
			let mut offers = self.phone.offers.lock();
			offers.sweep();
			match offers.0.get(&p.offer_id) {
				None => {
					return Err(AppError::NotFound("this pairing code expired or was used".into()))
				}
				// Only the connection that showed the code decides it (ADR-0142).
				Some(o) if !o.desk.ptr_eq(&Arc::downgrade(desk)) => return Err(not_yours()),
				Some(o) if o.claim.is_none() => {
					return Err(AppError::Conflict("no phone has scanned this code yet".into()))
				}
				Some(_) => offers.0.remove(&p.offer_id),
			}
		};
		let Some(Pending { role, scopes, claim: Some(claim), .. }) = pending else {
			return Err(AppError::NotFound("this pairing code expired or was used".into()));
		};
		if !p.allow {
			let _ = claim.decide.send(None);
			return Ok(Value::Null);
		}
		if claim.decide.is_closed() {
			return Err(AppError::Conflict("the phone left before it was allowed".into()));
		}
		let db = self.core.db.clone();
		let now = chrono::Utc::now().timestamp();
		let (name, conn_key, use_key) =
			(claim.name.clone(), claim.conn_key.clone(), claim.use_key.clone());
		let device = blocking(move || {
			db.with(|c| {
				phones::insert(
					c,
					&NewDevice {
						name: &name,
						role,
						scopes,
						conn_key: &conn_key,
						use_key: &use_key,
					},
					now,
				)
			})
		})
		.await?;
		let value = super::super::to_value(&device)?;
		let paired = PhonePaired {
			device: device.clone(),
			allowed_by: format!("{:?}", desk.client_type).to_lowercase(),
			at: now,
		};
		let session = self.phone.register(&device.id);
		let id = device.id.clone();
		if claim.decide.send(Some((device, session))).is_err() {
			// The phone left during the insert: it never learned its id, so the
			// row would be a paired phone that does not exist.
			let db = self.core.db.clone();
			let now = chrono::Utc::now().timestamp();
			blocking(move || db.with(|c| phones::revoke(c, &id, "left before pairing", now)))
				.await?;
			return Err(AppError::Conflict("the phone left before it was allowed".into()));
		}
		// A revoke between the insert and `register` found no phone to close.
		let (db, id) = (self.core.db.clone(), paired.device.id.clone());
		if blocking(move || db.read(|c| phones::get(c, &id)))
			.await?
			.is_none_or(|d| d.revoked_at.is_some())
		{
			self.phone.kick(Some(&paired.device.id));
			return Err(AppError::Conflict("the phone was revoked while it paired".into()));
		}
		self.tell_apps(CoreEvent::PhonePaired(paired));
		Ok(value)
	}

	/// Every app connected now, whoever made the request.
	fn tell_apps(&self, event: CoreEvent) {
		let msg = ServerMsg::Event(event);
		for c in self.clients.lock().values() {
			if c.client_type == ClientType::App {
				c.reply(&msg);
			}
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	fn redeem(ticket: [u8; 32]) -> Redeem {
		Redeem { ticket, name: "Pixel".into(), conn_key: vec![4; 65], use_key: vec![4; 65] }
	}

	#[test]
	fn an_expired_offer_cannot_be_claimed() {
		let dir = tempfile::tempdir().unwrap();
		let phone = Phone::new(dir.path().to_path_buf());
		let (tx, _rx) = tokio::sync::mpsc::unbounded_channel();
		let desk = Arc::new(Client::new(ClientType::App, tx, None));
		let add = |ticket: [u8; 32], expires: Instant| {
			let pending = Pending {
				ticket_hash: Sha256::digest(ticket).into(),
				role: Role::Owner,
				scopes: Scopes::watch_and_answer(),
				expires,
				desk: Arc::downgrade(&desk),
				claim: None,
			};
			phone.offers.lock().0.insert(uuid::Uuid::new_v4().to_string(), pending);
		};
		add([1; 32], Instant::now() - Duration::from_secs(1));
		assert!(matches!(phone.claim(redeem([1; 32])), Err(NotClaimed::Offer)));
		add([2; 32], Instant::now() + OFFER_TTL);
		assert!(phone.claim(redeem([2; 32])).is_ok());
		assert!(matches!(phone.claim(redeem([2; 32])), Err(NotClaimed::Offer)), "used once");
		let mut bidi = redeem([3; 32]);
		bidi.name = "Pixel\u{202E}4:652AHS".into();
		assert!(matches!(phone.claim(bidi), Err(NotClaimed::Name)));
		let mut long = redeem([3; 32]);
		long.name = "x".repeat(65);
		assert!(matches!(phone.claim(long), Err(NotClaimed::Name)));
	}
}
