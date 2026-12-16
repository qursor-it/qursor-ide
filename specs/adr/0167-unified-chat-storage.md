# ADR-0167 — Store local project conversations in SQLite

Accepted 2026-12-16. Supersedes the webview storage choice in ADR-0165.

## Context

Several conversations can belong to a single registered local project.
A reload should restore them in recent-first order, with their individual
selection and child results. An explicitly picked temporary folder should
leave no conversation record.

## Decision

Migration 9013 creates `unified_chats` in the desktop workspace database.
An id belongs to exactly one registered project and cannot be reassigned.
Removing the project cascades to its conversations. The native commands
`chat_list`, `chat_save` and `chat_delete` run off the main thread.
The renderer serializes writes and owns the JSON schema and redaction.
SQLite stores the title and timestamp separately from the opaque JSON object.
Only completed, sanitized conversation state belongs here. Credentials,
raw attachment bytes and CLI logs are excluded.

## Consequences

The renderer can read the complete collection in one call. Each JSON body
is limited to 16 MiB. The total storage budget is 64 MiB of UTF-8 payload,
including identifiers and titles. A save exceeding either limit is rejected
atomically. Existing conversations are never evicted to make room.
Project removal deletes matching local chats. This is ordinary local
SQLite storage, subject to the same backup and access controls as the
workspace database.
