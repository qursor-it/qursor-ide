//! F54. Keep the existing RPC reader as the only consumer of Codex events.
use super::{AppError, AppResult, Processes};
use serde_json::{json, Value};
use std::sync::mpsc::SyncSender;
use tokio::sync::oneshot;

struct Pending {
	id: String,
	text: String,
	reply: oneshot::Sender<AppResult<()>>,
}

pub(super) struct LiveTurn {
	thread: String,
	turn: String,
	input: SyncSender<Value>,
	pending: Option<Pending>,
	remaining: usize,
}

impl LiveTurn {
	pub(super) fn new(thread: &str, turn: &str, input: SyncSender<Value>) -> Self {
		Self { thread: thread.into(), turn: turn.into(), input, pending: None, remaining: 64_000 }
	}

	pub(super) fn confirm(&mut self, response: &Value, history: &mut String) {
		let Some(pending) = self.pending.take_if(|p| response["id"] == p.id) else {
			return;
		};
		let result = if response.get("error").is_none() && response["result"]["turnId"] == self.turn
		{
			self.remaining -= pending.text.len();
			history.push_str("\n\n");
			history.push_str(&pending.text);
			Ok(())
		} else {
			Err(AppError::Conflict("Codex did not confirm the update for this turn.".into()))
		};
		let _ = pending.reply.send(result);
	}
}

impl Processes {
	pub(super) fn steer(
		&self,
		request: &str,
		text: String,
	) -> AppResult<oneshot::Receiver<AppResult<()>>> {
		let unavailable = || {
			AppError::Conflict(
				"Steering requires an active Codex turn with no pending approval or update.".into(),
			)
		};
		let mut slots = self.0.lock();
		let live = slots
			.get_mut(request)
			.filter(|slot| !slot.cancelled && slot.pending.is_none())
			.and_then(|slot| slot.steering.as_mut())
			.filter(|live| live.pending.is_none())
			.ok_or_else(unavailable)?;
		if text.len() > live.remaining || text.trim().is_empty() {
			return Err(AppError::Conflict(
				"Enter a message within the 64 KB steering limit per turn.".into(),
			));
		}
		// String IDs cannot collide with the transport's sequential numeric requests.
		let id = uuid::Uuid::new_v4().to_string();
		let (reply, confirmation) = oneshot::channel();
		live.input
			.try_send(json!({
				"jsonrpc":"2.0", "id":id, "method":"turn/steer",
				"params":{"threadId":live.thread, "expectedTurnId":live.turn,
					"input":[{"type":"text","text":text}]}
			}))
			.map_err(|_| unavailable())?;
		live.pending = Some(Pending { id, text, reply });
		Ok(confirmation)
	}
}
