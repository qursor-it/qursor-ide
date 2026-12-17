# ADR-0178 — Per-turn MCP selection and explicit skills

Amends ADR-0166, ADR-0168 and ADR-0176 for F54.

## Context

A configured stdio server can execute code as the user. Skills can add large
amounts of text or instructions from a repository.

## Decision

Store definitions locally under a dedicated settings key. Apply project
overrides before a transient per-chat selection. Resolve names in Rust.
Only Codex Full Access and Claude Auto accept explicit servers. Claude
must leave safe mode to load them. Keep restricted mode, strict MCP config,
disable hooks and require host decisions. Other turns retain existing policy.
Pass no authentication settings. Do not write provider files.

## Consequences

The user must trust server executables, arguments and endpoints. Claude may
load project instructions. Configuration alone proves no connection. Skills
are inserted as editable text only on request.
