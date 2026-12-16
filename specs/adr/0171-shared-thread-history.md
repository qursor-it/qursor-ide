# ADR-0171 — One text history per chat thread

Supersedes the per-turn opt-in in ADR-0165 for F54.

## Context

Switching providers in a single thread should preserve the recent conversation.
Native provider session identifiers cannot be transferred.

## Decision

Show which other providers contributed recent text before sending. Send and
Enter both include that text by default. Allow the user to restrict history
to the selected provider before sending. Switching providers alone never
sends the transcript. Each delegate has its own independent history.

## Consequences

The destination provider can receive earlier text from other providers.
Keep the existing redaction, role filters and size limits. Exclude files,
tool events and approvals. A reply can quote prior messages.
