# ADR-0164 Retire scheduled sessions

## Context

The owner no longer uses recurring agent sessions. Removing only their controls would leave scheduled work running without a way to manage it.

## Decision

Supersede ADR-0026 and ADR-0030 and the routine tools in ADR-0028. Remove scheduling, manual triggers, management commands and routine tools from the desktop and core. Keep historical session attribution and existing database rows. No data migration runs.

## Consequences

Old project links open Sessions. Previously created sessions remain accessible. Older builds can still read saved schedules. This change takes effect when the updated desktop and core are running.
