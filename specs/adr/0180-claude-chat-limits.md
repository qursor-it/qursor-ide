# ADR-0180 — Claude limits from Unified Chat

Amends ADR-0086 for F34 and F54.

## Context

The noninteractive CLI has no terminal status line. A reset without a new
reading can therefore look like zero consumption for days.

## Decision

Use the CLI's rate_limit_event in the existing stream. Read explicitly named
five_hour and seven_day utilization, scoped to the profile used at launch.
Treat absent, expired and invalid values as unknown. Do not infer a window
from its reset date. Exclude expired Claude windows from snapshots.

## Consequences

The existing store updates all subscribers and retains unexpired partial
readings. A CLI that omits limits still needs the terminal or the optional
endpoint. No extra request, credential access or permission change is needed.
