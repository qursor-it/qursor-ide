//! The input lease (ADR-0139 §5, ADR-0145): typing from a phone needs one, and
//! the host keeps it, per device, so a reconnect does not lose it. Opened for
//! 10 minutes, extended by each keystroke the host accepts, never past 60
//! minutes from its opening, and ended when the device has been gone 60 s.

use std::collections::HashMap;
use std::time::{Duration, Instant};

/// How long a lease lasts without typing.
pub(super) const IDLE: Duration = Duration::from_secs(10 * 60);
/// The most a lease lasts from its opening; then the phone asks again.
pub(super) const CAP: Duration = Duration::from_secs(60 * 60);
/// How long a device may be disconnected and keep its lease.
pub(super) const AWAY: Duration = Duration::from_secs(60);
/// How long a challenge waits for its signature: room for a biometric prompt.
pub(super) const CHALLENGE: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Lease {
	cap: Instant,
	until: Instant,
	/// When the device's last connection ended, while it has none.
	away: Option<Instant>,
}

/// Every open lease, by device.
#[derive(Default)]
pub(super) struct Leases(HashMap<String, Lease>);

impl Leases {
	/// Opens (or opens again, with a new cap) the device's lease: when it ends
	/// without typing, and at the latest.
	pub(super) fn open(&mut self, device: &str, now: Instant) -> (Instant, Instant) {
		let lease = Lease { cap: now + CAP, until: now + IDLE, away: None };
		self.0.insert(device.to_string(), lease);
		(lease.until, lease.cap)
	}

	/// Whether the device may type now; a yes counts as activity and extends
	/// the lease. An ended lease is forgotten.
	pub(super) fn type_(&mut self, device: &str, now: Instant) -> bool {
		let Some(lease) = self.0.get_mut(device) else { return false };
		if now >= lease.until || now >= lease.cap || lease.away.is_some() {
			self.0.remove(device);
			return false;
		}
		lease.until = (now + IDLE).min(lease.cap);
		true
	}

	/// The device's last connection ended.
	pub(super) fn left(&mut self, device: &str, now: Instant) {
		if let Some(lease) = self.0.get_mut(device) {
			lease.away = Some(now);
		}
	}

	/// The device connected again: its lease is kept if it was gone under
	/// [`AWAY`], else ended.
	pub(super) fn back(&mut self, device: &str, now: Instant) {
		let Some(lease) = self.0.get_mut(device) else { return };
		match lease.away {
			Some(at) if now.duration_since(at) >= AWAY => {
				self.0.remove(device);
			}
			_ => lease.away = None,
		}
	}

	/// A revoke, new scopes, a new cap or a closed listener ends the leases it
	/// touches: every one with `None`.
	pub(super) fn end(&mut self, device: Option<&str>) {
		match device {
			Some(id) => {
				self.0.remove(id);
			}
			None => self.0.clear(),
		}
	}
}

#[cfg(test)]
mod tests {
	use super::*;

	const MIN: Duration = Duration::from_secs(60);

	#[test]
	fn a_lease_lasts_ten_minutes_without_typing_and_typing_extends_it() {
		let (mut l, t) = (Leases::default(), Instant::now());
		assert!(!l.type_("d", t), "no lease, no typing");
		l.open("d", t);
		assert!(l.type_("d", t + 9 * MIN));
		// Extended from the last keystroke, not from the opening.
		assert!(l.type_("d", t + 18 * MIN));
		assert!(!l.type_("d", t + 29 * MIN), "ten minutes idle ends it");
		assert!(!l.type_("d", t + 30 * MIN), "and it stays ended");
	}

	#[test]
	fn typing_never_carries_a_lease_past_an_hour_from_its_opening() {
		let (mut l, t) = (Leases::default(), Instant::now());
		let (_, cap) = l.open("d", t);
		assert_eq!(cap, t + CAP);
		for m in (5..60).step_by(5) {
			assert!(l.type_("d", t + m * MIN), "at {m} minutes");
		}
		assert!(!l.type_("d", t + 60 * MIN));
		// Opening again starts a new hour.
		l.open("d", t + 61 * MIN);
		assert!(l.type_("d", t + 62 * MIN));
	}

	#[test]
	fn a_device_gone_a_minute_loses_its_lease_and_one_back_sooner_keeps_it() {
		let (mut l, t) = (Leases::default(), Instant::now());
		l.open("d", t);
		l.left("d", t);
		assert!(!l.type_("d", t + Duration::from_secs(1)), "no typing while away");
		l.open("d", t);
		l.left("d", t);
		l.back("d", t + Duration::from_secs(59));
		assert!(l.type_("d", t + Duration::from_secs(60)));
		l.left("d", t + MIN);
		l.back("d", t + 2 * MIN);
		assert!(!l.type_("d", t + 2 * MIN));
	}

	#[test]
	fn an_end_touches_its_device_or_every_device() {
		let (mut l, t) = (Leases::default(), Instant::now());
		l.open("a", t);
		l.open("b", t);
		l.end(Some("a"));
		assert!(!l.type_("a", t));
		assert!(l.type_("b", t));
		l.open("a", t);
		l.end(None);
		assert!(!l.type_("a", t) && !l.type_("b", t));
	}
}
