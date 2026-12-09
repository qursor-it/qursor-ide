//! Where the terminal manager and the routine runner say what happened.
//!
//! Neither knows what listens: the app translates each event into a Tauri
//! event (`tauri_sink`), a headless core forwards it over a socket
//! (specs/10-performance.md P9, docs/superpowers/specs/2026-11-26-local-core-design.md).

use serde::Serialize;

use crate::attention::AttentionNotice;
use crate::services::agent_policy::ConfirmEvent as AgentConfirmEvent;
use crate::services::routines::FireEvent;
use crate::services::terminal::{
	AgentRunEvent, IdeOpenFileEvent, IdeStatusEvent, SessionAdoptedEvent, SessionStart,
	SessionWorktreeEvent, TerminalExitEvent, TerminalStatusEvent,
};

pub trait EventSink: Send + Sync + 'static {
	fn emit(&self, event: CoreEvent);

	/// For an event only a renderer acts on: emitted while one is connected,
	/// otherwise `or_else` runs instead. A sink that tells no clients apart emits.
	fn emit_to_renderer(&self, event: CoreEvent, or_else: Box<dyn FnOnce() + '_>) {
		let _ = or_else;
		self.emit(event);
	}
}

#[derive(Debug, Clone, Serialize)]
#[serde(
	tag = "event",
	content = "payload",
	rename_all = "camelCase",
	rename_all_fields = "camelCase"
)]
pub enum CoreEvent {
	/// Raw bytes: encoding them for the wire is the sink's business.
	TerminalData {
		terminal_id: String,
		#[serde(skip)]
		bytes: Vec<u8>,
	},
	TerminalStatus(TerminalStatusEvent),
	TerminalExit(TerminalExitEvent),
	SessionAdopted(SessionAdoptedEvent),
	SessionWorktree(SessionWorktreeEvent),
	AgentSessionStart(SessionStart),
	DelegationsChanged {
		project_id: String,
	},
	IdeOpenFile(IdeOpenFileEvent),
	IdeStatus(IdeStatusEvent),
	AgentTerminalRun(AgentRunEvent),
	AgentTerminalConfirm(AgentConfirmEvent),
	RoutinesChanged {
		project_id: String,
	},
	RoutineFire(FireEvent),
	/// A session wants you and no client window is focused (F32): shown by the app.
	Attention(AttentionNotice),
	/// A phone scanned a pairing code and waits for Allow (F52, ADR-0140 §3).
	/// Sent only to the desk that made the offer.
	PhonePairRequest(PhonePairRequest),
	/// A phone was paired: told to every app connected, so a pairing no human
	/// made is seen (ADR-0142).
	PhonePaired(PhonePaired),
	/// A phone typed into a terminal (F52, ADR-0145): told to every app, at most
	/// every 2 s per phone and terminal; the app clears it after 5 s without one.
	PhoneTyping(PhoneTyping),
	/// To one phone: input it sent without a lease was dropped (ADR-0145).
	LeaseEnded {},
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneTyping {
	pub device_id: String,
	pub device_name: String,
	pub terminal_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhonePaired {
	pub device: crate::services::phones::Device,
	/// The `clientType` the allowing connection declared: self-declared.
	pub allowed_by: String,
	pub at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhonePairRequest {
	pub offer_id: String,
	pub device_name: String,
	/// Of the connection key, as `phone.devices` will show it.
	pub fingerprint: String,
}
