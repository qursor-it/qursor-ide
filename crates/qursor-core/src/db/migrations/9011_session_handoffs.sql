-- Sessions started by "Continue with…" (F53, ADR-0150): which session and agent
-- each was handed over from, and how much of the source transcript existed then
-- (`from_bytes`, so a later handoff can send only what came after). No foreign
-- key to `sessions`: the id is recorded before any transcript exists (0007).
CREATE TABLE session_handoffs (
	session_id      TEXT PRIMARY KEY,
	from_session_id TEXT NOT NULL,
	from_agent      TEXT NOT NULL,
	from_bytes      INTEGER NOT NULL,
	created_at      INTEGER NOT NULL
);
