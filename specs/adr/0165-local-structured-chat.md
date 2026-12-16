# ADR-0165 — Local structured chat alongside terminal sessions

## Context

F53 transfers terminal sessions. A common transcript needs structured text,
a per-turn choice of provider and a clear point of consent before transfer.

## Decision

Keep F53 and terminal ownership in locus-core. For F54 use bounded desktop
subprocesses like the usage monitor. Codex speaks app-server and other supported
agents speak ACP. Each invocation has a process-tree guard, timeout and request
identifier. The CLI owns its authentication. Locus stores the visible transcript
in the desktop webview per project. It sends a bounded text excerpt over stdin
to a fresh session. The user must opt in on each cross-provider turn.
Claude Code remains available in the original terminal via its native login.

## Consequences

The transcript can survive a restart and does not depend on a vendor resume
identifier. Earlier context consumes quota again. Tool state is not portable.
The pilot is local to the desktop and does not support background turns,
remote hosts or mobile mirroring. ACP runtimes can have their own permissions.
No Locus approval is implied by starting a conversation.
