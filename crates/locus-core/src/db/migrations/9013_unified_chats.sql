-- F54, ADR-0167. Keep payload size available without reading large text fields.
CREATE TABLE unified_chats (
	id TEXT PRIMARY KEY NOT NULL,
	project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	title TEXT NOT NULL,
	updated_at INTEGER NOT NULL,
	data TEXT NOT NULL,
	payload_bytes INTEGER NOT NULL CHECK (payload_bytes > 0)
);

CREATE INDEX unified_chats_project ON unified_chats(project_id);
CREATE INDEX unified_chats_recent ON unified_chats(updated_at DESC, id);
