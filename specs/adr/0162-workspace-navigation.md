# ADR-0162 — Workspace navigation

## Context

A user with many projects switches chats across projects, reviews files in one
chat and moves between repositories, drawings and SSH terminals. Fixed columns
leave little room for the active task.

## Decision

Supersedes the placement rules of ADR-0093, 0100, 0115, 0158 and 0160.
The top header holds the looping 28px mark, four labelled modes, palette and
settings. Animation preferences and blur still apply. The second row keeps
independent groups and actions per mode. Project and canvas libraries can
be dismissed. Git and Servers keep collapsible working trees and directories.
Session-local navigation owns file previews and delegated chats.
Keep live terminal ownership, approvals, close confirmations and shortcuts.

## Consequences

The application rail is horizontal. An inactive mode retains its tools without
taking space. The agent activity dialog and the compact footer remain alternative
routes to a running delegation.
