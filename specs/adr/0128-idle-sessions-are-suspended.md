# ADR-0128 — Idle sessions are suspended

## Context

Every open session tab is a live `claude` process with its own MCP servers, and
nothing ever closed one. An app left open for weeks held them all: a colleague
saw 21 `claude.exe` alive, 18 of them idle for 2 to 19 days, about 4.5 GB. The
terminal title cannot tell a session that finished from one waiting on a
permission: both show `✳`. Resuming costs about 1.5 s (2.2 s with a 6 MB
transcript) and no extra tokens, since the prompt cache is gone after 15 idle
minutes anyway. The design is
`docs/superpowers/specs/2026-12-01-session-suspend-design.md`; ADR-0005 (quit
kills every PTY) and ADR-0127 (the core owns the terminals) still hold.

## Decision

The core suspends a Claude Code session when all of these hold: its title
status is `waiting_input`; at least one hook event arrived and the last turn
ended (`Stop`); no request is open (permission, `AskUserQuestion`,
elicitation); the last `Stop` listed no background task and no scheduled cron;
no input or output for N minutes; its tab is not shown in any window, focused
or not (a window beside the one in front is still being looked at); it is not
a parent with live delegates (ADR-0125, ADR-0126) nor a delegate; and no spawn
or kill is running on it. The setting is `sessionSuspendMinutes` in the
`settings` table, default 15, `0` is never. A tick every 30 s checks the rule.
A session that never reported a hook is never suspended.

The signal is Claude Code's own hooks. Every Claude session gets an `http`
hook block in the `--settings` it already received for the statusline, pointing
at the `/hooks` route of its per-session tools server, with the same bearer
token as `/mcp`. The hooks only observe: the route always answers 200 with an
empty body, so it never allows, denies, blocks or changes anything, and the
user's own hooks and settings are untouched (probed: ours add to theirs). A
hook payload is never logged.

Suspending is the existing kill of the whole process tree, marked: the exit
event carries `suspended: true`. The core remembers the suspended sessions in
memory (`terminal.suspended`) until the session spawns again. The tab stays,
marked "Suspended", and keeps its last screen. When it comes to the front in a
focused window the renderer spawns it again with `--resume` and shows
"Resuming…" until the new screen draws its first output, or, when keys were
held, until the CLI is ready. Keys typed before the new screen draws are held
and delivered at the first `waiting_input`; the first key typed into
the new screen, or a resume that dies, drops them, because delivering them
could answer a dialog the owner has not read.

Windows only, until the process-group kill of issue #12: on macOS and Linux
there is no suspension and no resume at focus. Codex, OpenCode, footer shells
and SSH tabs are never suspended.

## Consequences

When in doubt the session stays on: the error this accepts is "uses RAM", never
"lost your request". An Esc-interrupted turn or an Esc-denied permission fires
no hook, so that session stays awake until the next completed turn. A status
line with `refreshInterval` produces periodic output and keeps its session
awake. After `/clear` the tab adopts the new session id at the next prompt or
turn end (the `UserPromptSubmit` or `Stop` hook naming it, issue #14), and is
then suspended and resumed as the conversation on screen. A session cleared and
left idle keeps the old id until then (`SessionStart` is not delivered over
http hooks, probe 2026-12-01), so a suspend in between resumes the pre-clear
conversation. A late hook naming the old id moves the tab back; accepted, as it
is also what makes `/resume` work. A
resumed session is suspendable again although an idle resume fires no hook,
because the core remembers that hooks were live for it. A failed resume can be
retried once per renderer reload, since the core keeps the session in
`terminal.suspended`. A process the agent started detached outside
Claude's own background-task mechanism is killed with the session; the owner
accepted that. A routine always starts a new session id, so it never meets a
suspended one. Tabs restored after an app restart are unchanged (F16). Plan 2
(sessions outliving the app) inherits the rule: with no window, the visibility
condition is always false.
