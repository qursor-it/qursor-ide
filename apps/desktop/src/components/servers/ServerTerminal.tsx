import type { AppError } from '@factorai/types';
import { useEffect, useRef } from 'react';
import {
	attachStream,
	disposeTerminal,
	fitToHost,
	getOrCreateTerm,
	type PooledTerm,
	showOnly,
} from '@components/terminal/Terminal';
import { coreClient } from '@lib/core/client';
import { formatError, isAppError } from '@lib/errors';
import { cmd } from '@lib/tauri';
import { type ServerTab, useServerStore } from '@store/serverStore';
import { flushPendingKills, type RunningShell } from '@components/servers/pendingKills';

/** Answers to host-key prompts, keyed by tab: `true` trusts the fingerprint. */
const hostKeyAnswers = new Map<string, (trust: boolean) => void>();

/** Called by the host-key dialog with the human's decision. */
export function answerHostKey(tabKey: string, trust: boolean): void {
	hostKeyAnswers.get(tabKey)?.(trust);
	hostKeyAnswers.delete(tabKey);
	useServerStore.getState().setPendingHostKey(null);
}

function isHostKey(e: unknown): e is AppError & { kind: 'HostKey' } {
	return isAppError(e) && e.kind === 'HostKey';
}

/**
 * The tab's PTY: the live one if a reload left it running, else a new login.
 * An unknown host key waits for the human; nothing is trusted on their behalf.
 */
async function ensureShell(
	tabKey: string,
	serverId: string,
	cols: number,
	rows: number,
): Promise<string> {
	const live = useServerStore.getState().tabs.find((t) => t.key === tabKey)?.terminalId;
	if (live) return live;
	let accept: string | undefined;
	for (;;) {
		try {
			const id = await cmd.serverOpenShell(serverId, tabKey, cols, rows, accept);
			useServerStore.getState().attach(tabKey, id);
			// A tab that already has its agent (an agent's own session, or one
			// restored after a restart) lends the new PTY to it straight away.
			const agent = useServerStore.getState().tabs.find((t) => t.key === tabKey)?.agent;
			if (agent) await cmd.agentLinkTerminal(id, agent.sessionId, agent.mode);
			return id;
		} catch (e) {
			if (!isHostKey(e) || accept) throw e;
			const fingerprint = e.message;
			const trust = await new Promise<boolean>((resolve) => {
				hostKeyAnswers.set(tabKey, resolve);
				useServerStore.getState().setPendingHostKey({ tabKey, serverId, fingerprint });
			});
			if (!trust) throw new Error('host key not trusted, nothing was sent to the server');
			accept = fingerprint;
		}
	}
}

/**
 * A core tab's shell on the server's own qursor-core (F51): the one already
 * running under this tab's key if there is one, as after a restart of the app,
 * else a new one in the server's start folder or the login directory.
 */
const isOpen = (key: string) => useServerStore.getState().tabs.some((t) => t.key === key);

/** What a host agent tab says when its agent is no longer running there. */
export const HOST_SESSION_ENDED = 'The session ended on the server.';

/** Host agent tabs allowed to start their agent on their next connection: a
 *  new session, or one the human resumed. A tab that is only reconnected never
 *  starts one, so an agent that ended stays ended (ADR-0136). */
const mayStart = new Set<string>();

export function allowStart(tabKey: string): void {
	mayStart.add(tabKey);
}

type RunningTerminal = RunningShell & { sessionId?: string | null; kind?: string };

async function ensureCoreShell(
	tabKey: string,
	serverId: string,
	startDir: string | null,
	cols: number,
	rows: number,
): Promise<string> {
	const live = useServerStore.getState().tabs.find((t) => t.key === tabKey)?.terminalId;
	if (live) return live;
	const host = coreClient(serverId);
	const running = await host.request<RunningTerminal[]>('terminal.list');
	void flushPendingKills(host, serverId, running);
	// Closed while connecting: its kill was left for later, so nothing may start.
	if (!isOpen(tabKey)) throw new Error('the tab was closed');
	const session = useServerStore.getState().tabs.find((t) => t.key === tabKey)?.hostSession;
	let id = running.find(
		(t) =>
			t.clientKey === tabKey ||
			(session !== undefined && t.kind === 'agent' && t.sessionId === session.sessionId),
	)?.id;
	// Found or started, a permission to start is used up either way.
	const allowed = mayStart.delete(tabKey);
	if (!id && session) {
		if (!allowed) throw new Error(HOST_SESSION_ENDED);
		({ id } = await host.request<{ id: string }>('terminal.spawn', {
			sessionId: session.sessionId,
			projectId: session.projectId,
			cwd: session.cwd,
			agent: session.agent,
			clientKey: tabKey,
			cols,
			rows,
		}));
		if (!isOpen(tabKey)) {
			await host.request('terminal.kill', { id }).catch(() => {});
			throw new Error('the tab was closed');
		}
	} else if (!id) {
		({ id } = await host.request<{ id: string }>('shell.spawn', {
			clientKey: tabKey,
			projectId: `host:${serverId}`,
			cwd: startDir ?? '',
			cols,
			rows,
		}));
		if (!isOpen(tabKey)) {
			await host.request('terminal.kill', { id }).catch(() => {});
			throw new Error('the tab was closed');
		}
	}
	useServerStore.getState().attach(tabKey, id);
	return id;
}

/**
 * The active SSH session's terminal, filling the work card (F45).
 *
 * The same pooled xterm and byte stream as every other terminal: switching
 * tabs only shows another pooled host, so a session's scrollback survives it,
 * and a dead tab's terminal is thrown away and logs in again when revived.
 */
export function ServerTerminal({ tab, startDir }: { tab: ServerTab; startDir: string | null }) {
	const containerRef = useRef<HTMLDivElement>(null);
	const entryRef = useRef<PooledTerm | null>(null);
	const { key, dead, serverId, via } = tab;
	const onCore = via === 'core';

	useEffect(() => {
		const container = containerRef.current;
		if (!container || dead) return;
		const entry = getOrCreateTerm(
			key,
			container,
			() => useServerStore.getState().tabs.find((t) => t.key === key)?.terminalId ?? undefined,
			onCore ? serverId : undefined,
		);
		entryRef.current = entry;
		if (entry.host.parentElement !== container) container.appendChild(entry.host);
		showOnly(container, entry);
		fitToHost(entry);
		requestAnimationFrame(() => fitToHost(entry));
		attachStream(
			entry,
			(cols, rows) =>
				(onCore
					? ensureCoreShell(key, serverId, startDir, cols, rows)
					: ensureShell(key, serverId, cols, rows)
				).catch((e: unknown) => {
					// A tab that never got a shell is dead, with Reconnect and the reason.
					useServerStore.getState().fail(key, formatError(e));
					throw e;
				}),
			onCore ? "Could not open a shell on the server's core" : 'Could not open the SSH session',
			() => {
				const id = useServerStore.getState().tabs.find((t) => t.key === key)?.terminalId;
				if (id) useServerStore.getState().markDead(id);
			},
		);
		entry.term.focus();
		const ro = new ResizeObserver(() => fitToHost(entry));
		ro.observe(container);
		return () => ro.disconnect();
		// Keyed on primitives: the tab object changes on every attach.
	}, [key, dead, serverId, onCore, startDir]);

	return (
		<div className="relative h-full w-full bg-terminal p-2">
			<div ref={containerRef} className="relative h-full w-full" data-testid="server-terminal" />
		</div>
	);
}

/** Throw a dead tab's terminal away so the next render logs in again. */
export function reconnectTab(key: string): void {
	disposeTerminal(key);
	useServerStore.getState().revive(key);
}
