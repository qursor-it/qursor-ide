# ADR-0168 — Explicit editing in a structured chat

Accepted 2026-12-16. Amends ADR-0165 and ADR-0166 for F54.

## Context

A chat user may need a project change. Provider permission systems vary.
A one-time approval has to reach the specific CLI process waiting for it.

## Decision

Keep Ask as the default. Each send carries an explicit mode. Edit permits
workspace operations. Codex uses workspace-write with approval on request.
The sandbox can allow changes without another prompt. ACP agents follow
their own local policies and may request a single decision. Claude Code uses
its native CLI with restricted tools. Keep existing sign-in checks.

The backend generates an unpredictable identifier per decision and sends
the operation details to the active chat. Only an explicit user response
matching the live turn and decision can approve it. Decline unsupported,
ambiguous or persistent grants. Cancel on Stop, teardown or deadline. Never
include pending requests or grants in history or transfer them to a child.

## Consequences

The client must explain the difference between sandboxed edits and
per-operation approval. Switching agents starts with Ask. The provider may
still deny a requested operation. Stopping does not roll back prior changes.
