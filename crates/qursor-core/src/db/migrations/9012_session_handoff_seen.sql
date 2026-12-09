-- How far one session has seen another's transcript (F53, ADR-0152): session
-- `session_id` has seen `seen_session_id` up to `seen_to`, a position in the
-- seen session's transcript (bytes of a file, OpenCode's part rowid). Written
-- when a handoff goes back to a session that already ran in the chain, so the
-- next one carries only what came after. No foreign key, as 9011.
CREATE TABLE session_handoff_seen (
	session_id      TEXT NOT NULL,
	seen_session_id TEXT NOT NULL,
	seen_to         INTEGER NOT NULL,
	created_at      INTEGER NOT NULL,
	PRIMARY KEY (session_id, seen_session_id)
);
