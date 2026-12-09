# ADR-0150 — A session is continued with another agent through a rendered handoff

**Status.** Accepted (2026-12-09). Specified as F53. Builds on ADR-0078 (a human
gesture starts a session with its first message) and amends its prompt-shape
rule for this text. Not a delegation (ADR-0125, ADR-0126). Respects ADR-0118
(OpenCode's transcript is not read).

## Context

The owner wants to switch provider in the middle of a session, as T3 Code
(provider handoff) and Orca (harness switch, built but not released) do. Both
hold the conversation as data, because they drive agents through structured
protocols. Qursor runs each agent's real CLI in a PTY (ADR-0127), so it does not
hold the conversation; it can read the transcript each CLI writes (Claude's
JSONL, Codex's rollout), as the indexer and the intelligence extractor already
do.

## Decision

1. **"Continue with <agent>"** on a session starts a new session of another
   agent in the same project and folder (the source's live cwd, else its
   worktree, else the project). Its first message is a handoff Qursor renders
   from the source transcript. The source session is not changed and stays
   resumable. Each agent keeps its own login and profile; Qursor handles no
   credential.
2. **The handoff** (`services::handoff`, core): the first user message (the
   task), the latest user and assistant messages, then as much of the rest as
   fits, newest first, rendered oldest first, with the count of what was left
   out. Tool output is cut to its last 2,000 characters, tool input to 300.
   Everything is redacted (`services::redact`), because the text goes to
   another vendor. It is wrapped in `<qursor-handoff from=… session=…>` with a
   preamble saying it is context, not new instructions, and ends with
   `Continued from <Agent>: <title>`, which becomes the new session's title. A
   handoff inside the source is de-tagged, so blocks never nest.
3. **The budget is the argv limit**: 64,000 bytes on Unix (about 16k tokens,
   T3 Code's default), less on Windows (an `.exe` command line holds 32,767
   characters; a `.cmd` shim goes through PowerShell and cmd.exe). The prompt is
   argv (ADR-0026 §4), not typed input. ADR-0078's "one line, no double quote,
   no percent" shape lives only in the review prompt's builder: the core passes
   `initial_prompt` as one argument, unchanged, so on Unix and for a Windows
   `.exe` the multi-line handoff arrives intact. A Windows `.cmd` shim goes
   through PowerShell and cmd.exe, which cut at the first line feed and drop
   `"`: there the handoff is flattened to one line (line breaks become ` // `,
   `"` becomes `'`, `%` is dropped) within 6,000 bytes.
4. **A turn in progress is refused**, not queued: while the source agent is
   working or has an open request, Continue is disabled and the core answers
   `Conflict`. Orca's queued switch needs a stored intent and a watcher; the
   menu already shows the state.
5. **The relation is stored** (`session_handoffs`: session, source, source
   agent, the source transcript's size at the handoff, time), carried when a
   Codex or OpenCode id is adopted. The new session shows "Continued from …"
   with a link back. The stored size is what a later delta needs.
6. **Sources**: Claude Code and Codex. OpenCode can be a target only.

## Consequences

- Context crosses as a summary, not as the source's full state: thinking,
  caches and exact tool state are lost. Long sessions lose their middle first.
- The transcript formats are not public contracts; fixtures pin what is read,
  and a format change shows as a thinner handoff, not a failure.
- The handoff is argv for the life of the process: on a shared machine other
  users can read `/proc/<pid>/cmdline`. Fine for the desktop; hosts (ADR-0136)
  need another delivery path before they get this.
- Switching back to an agent that already has a session in the chain starts a
  new session with the whole handoff. Passing only the delta to the earlier
  session (T3 Code's `delta_since_target_last_seen`) is a later slice.
- The Windows budgets are computed from documented limits, not tried on
  Windows.
