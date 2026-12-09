-- Phones paired to this host (F52, ADR-0139, ADR-0140). Public keys only: no
-- secret is stored. A revoked device keeps its row, so its audit stays readable.
CREATE TABLE phone_devices (
	id             TEXT PRIMARY KEY,
	name           TEXT NOT NULL,
	role           TEXT NOT NULL CHECK (role IN ('owner', 'teammate')),
	scopes         TEXT NOT NULL,
	conn_key       BLOB NOT NULL,
	use_key        BLOB NOT NULL,
	paired_at      INTEGER NOT NULL,
	last_used_at   INTEGER NOT NULL,
	revoked_at     INTEGER,
	revoked_reason TEXT
);
CREATE INDEX phone_devices_conn_key ON phone_devices (conn_key);

-- What each device did (ADR-0139 §7): method and result, never the bytes typed.
-- Append-only: the triggers refuse every update, every delete, and an insert
-- over an existing row (REPLACE deletes without firing the delete trigger).
-- They guard against this app's own code, not against someone holding the file.
CREATE TABLE phone_audit (
	id        INTEGER PRIMARY KEY,
	at        INTEGER NOT NULL,
	device_id TEXT NOT NULL,
	method    TEXT NOT NULL,
	result    TEXT NOT NULL
);
CREATE INDEX phone_audit_device ON phone_audit (device_id, at);
CREATE TRIGGER phone_audit_no_update BEFORE UPDATE ON phone_audit
BEGIN SELECT RAISE(ABORT, 'phone_audit is append-only'); END;
CREATE TRIGGER phone_audit_no_delete BEFORE DELETE ON phone_audit
BEGIN SELECT RAISE(ABORT, 'phone_audit is append-only'); END;
CREATE TRIGGER phone_audit_no_replace BEFORE INSERT ON phone_audit
WHEN EXISTS (SELECT 1 FROM phone_audit WHERE id = NEW.id)
BEGIN SELECT RAISE(ABORT, 'phone_audit is append-only'); END;

-- The host's choices for phones: the scope cap and where the listener binds.
-- One row.
CREATE TABLE phone_host (
	id   INTEGER PRIMARY KEY CHECK (id = 1),
	cap  TEXT,
	bind TEXT,
	port INTEGER
);
