# ADR-0175 — Separate archived chat text from provider context

Amends ADR-0171 and ADR-0172 for F54.

## Context

The latest messages can crowd out the original task. A saved transcript also
outlives a provider process and can be much larger than the next request.

## Decision

Keep native persistence opt-in. Recommend it for ongoing project threads and
explain the separate CLI copy. A temporary attachment turn never resumes a
session. Retain the previous confirmed cursor for a subsequent eligible text
delta. Never reuse a cursor across identity boundaries or after an ambiguous
native failure. Never retry interrupted work without user action.

Archive up to 500 text messages per thread. Keep the original user objective
and the newest messages when reducing the archive or selecting up to 100
eligible candidates. Bound replay independently in Rust using the available
window hint. Preserve filtering, redaction and quoted history. Do not send
extra model requests to summarize history automatically.

## Consequences

The archive remains subject to SQLite limits. Earlier messages already lost
cannot be reconstructed. Native provider state can consume context even with
zero bytes of local replay. Report replay separately from provider token usage.
