//! What a phone may call and see (ADR-0139 §3). The table is the allowlist, as
//! Orca's routing table is (`runtime-rpc-mobile-method-routing.ts`): a method
//! not in it does not exist for a phone. Each one names the scope it needs; the
//! call then goes to the desktop protocol's own implementation.

use std::time::Instant;

use locus_wire::scopes::Scope;

use crate::services::event_sink::CoreEvent;

/// Every method a phone may call, and the scope each needs. Never here: the
/// vault, usage keys, servers, tunnels, SFTP, hosts, core administration, the
/// IDE bridge, lending a terminal to an agent, policies, `phone.*`, and killing
/// a terminal, which goes only through `confirm.prepare` and `confirm.run`
/// (`confirm::CONFIRMED`, ADR-0148), as does an answer's Run. Typing itself is
/// a terminal frame under the input lease, not a method.
pub(super) const TABLE: &[(&str, Scope)] = &[
	("terminal.list", Scope::Read),
	("terminal.attach", Scope::Read),
	("terminal.detach", Scope::Read),
	("project.list", Scope::Read),
	("delegations.list", Scope::Read),
	("agentTerminal.pending", Scope::Read),
	("agentTerminal.answer", Scope::Answer),
	("delegations.resolve", Scope::Answer),
	("session.start", Scope::Lifecycle),
	("terminal.spawn", Scope::Lifecycle),
	("device.self", Scope::DeviceSelf),
	("device.revokeSelf", Scope::DeviceSelf),
	("lease.challenge", Scope::Input),
	("lease.open", Scope::Input),
];

pub(super) fn scope_of(method: &str) -> Option<Scope> {
	TABLE.iter().find(|(m, _)| *m == method).map(|(_, s)| *s)
}

/// The events a phone with `read` gets: what its terminals and agents do, and
/// what waits for an answer.
pub(crate) fn sees(event: &CoreEvent) -> bool {
	matches!(
		event,
		CoreEvent::TerminalStatus(_)
			| CoreEvent::TerminalExit(_)
			| CoreEvent::DelegationsChanged { .. }
			| CoreEvent::AgentTerminalConfirm(_)
			| CoreEvent::Attention(_)
	)
}

/// Requests per second a phone may make, and the burst above it.
const RATE: f64 = 20.0;
const BURST: f64 = 40.0;
/// Input frames a second, and the burst: live typing with a held key, which
/// repeats about 30 times a second, stays under it.
const INPUT_RATE: f64 = 60.0;
const INPUT_BURST: f64 = 120.0;

/// A token bucket.
pub(super) struct Bucket {
	rate: f64,
	burst: f64,
	tokens: f64,
	at: Instant,
	/// Refusing since the last call it let through.
	refusing: bool,
}

impl Bucket {
	pub(super) fn new() -> Bucket {
		Bucket { rate: RATE, burst: BURST, tokens: BURST, at: Instant::now(), refusing: false }
	}

	/// For a phone's input frames.
	pub(super) fn input() -> Bucket {
		Bucket {
			rate: INPUT_RATE,
			burst: INPUT_BURST,
			tokens: INPUT_BURST,
			at: Instant::now(),
			refusing: false,
		}
	}

	/// Takes one token; false when none is left.
	pub(super) fn take(&mut self, now: Instant) -> bool {
		let refill = now.duration_since(self.at).as_secs_f64() * self.rate;
		self.tokens = (self.tokens + refill).min(self.burst);
		self.at = now;
		if self.tokens < 1.0 {
			return false;
		}
		self.tokens -= 1.0;
		self.refusing = false;
		true
	}

	/// True for the first refusal of a run only, so a flood leaves one audit
	/// row, not one per request.
	pub(super) fn first_refusal(&mut self) -> bool {
		!std::mem::replace(&mut self.refusing, true)
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::time::Duration;

	#[test]
	fn the_table_names_no_desk_method() {
		for m in [
			"vault.list",
			"vault.unlock",
			"usage.setGoKey",
			"server.list",
			"host.connect",
			"sftp.list",
			"tunnel.start",
			"core.shutdown",
			"core.suspendAll",
			"ide.reportUi",
			"agentTerminal.link",
			"terminal.kill",
			"phone.offer",
			"phone.allow",
			"phone.listen",
			"phone.devices",
			"phone.revoke",
		] {
			assert_eq!(scope_of(m), None, "{m}");
		}
		assert_eq!(scope_of("agentTerminal.answer"), Some(Scope::Answer));
	}

	#[test]
	fn the_bucket_allows_a_burst_then_the_rate() {
		let start = Instant::now();
		let mut b = Bucket::new();
		b.at = start;
		assert_eq!((0..50).filter(|_| b.take(start)).count(), 40);
		assert!(b.take(start + Duration::from_millis(60)), "one token back after 50 ms");
		assert!(!b.take(start + Duration::from_millis(60)));
		assert!(b.first_refusal());
		assert!(!b.first_refusal(), "one audit row per run of refusals");
		assert!(b.take(start + Duration::from_secs(1)));
		assert!(b.first_refusal(), "a new run after a call went through");
	}
}
