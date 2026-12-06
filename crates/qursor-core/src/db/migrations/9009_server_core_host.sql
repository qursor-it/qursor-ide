-- A server whose tabs run on its own qursor-core, reached through an SSH
-- tunnel (F51, ADR-0132). Additive only, as every migration since 9000.
ALTER TABLE servers ADD COLUMN core_host INTEGER NOT NULL DEFAULT 0;
