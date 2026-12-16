# Antigravity quota readings for Orbit

## Contract

Orbit on Windows reads the signed-in Antigravity CLI's quota with
`agy usage --json`. Google documents this subcommand starting with version
1.5.22. It requires the account sign-in flow, and is unavailable for Gemini API
key users. Locus checks the version first, never sends a prompt, never reads
credentials and never launches a sign-in command. Missing and older
installations produce no row. The launch uses a direct executable, closed
stdin, hidden console, bounded stdout and a timeout with process-tree cleanup.

The CLI returns model groups with independent limits. For each of the 5h
and weekly windows, show the highest consumed percentage across groups.
Take the reset time from that same bucket. A passed reset reads zero until
the next observation. Keep separate buckets in memory for re-evaluation at
reset time. Ignore count-only and unrecognised buckets. Keep the last reading
on a transient failure and apply F34's 15-minute stale marker.

Automatic polling is scoped to the taskbar. The widget and Antigravity slot
must both be enabled for polling. Refresh at startup and every five minutes,
and respond to manual refresh through the same coalesced request as the other
providers. The settings preview reads the cached summary through the existing
`get_usage` and `usage:changed` bridge with source `antigravityCli`. No quota
snapshot or account identity is written to disk.

## Unified chat preflight

Before starting Antigravity ACP, Locus checks the account quota on every
platform. The quota process and ACP child both remove Google and Gemini API
key environment variables. An unreadable quota fails the check. Until the
selected model can be associated with its quota group, a fully used 5h or
weekly window in any group also prevents a new ACP turn. The CLI
controls account selection and any credit overages. A quota reading alone
cannot establish whether a user enabled credit overages in their account.

## Evidence

* [Google's usage command](https://antigravity.google/docs/cli/commands/usage/)
  documents the CLI version, authentication, shared model groups and output
  formats.
* [A Windows CLI 1.5.30 report](https://github.com/ersinkoc/phonebox/issues/1683)
  shows the JSON envelope under `command.data.groups[].buckets[]` and the
  fields `window`, `remaining_fraction` and optional `reset_time`.
* [Earlier reports](https://github.com/Leopoldius/agy-plugin-manager/blob/main/docs/antigravity_usage.md)
  document the same envelope in slash-command output. The implementation uses
  only the dedicated usage subcommand.
