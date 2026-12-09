import { formatError, isAppError } from '@factorai/core-client';
import type {
	ConfirmEvent,
	Delegation,
	DelegationList,
	Project,
	TerminalStatusDto,
} from '@factorai/types';
import { Button, IconButton } from '@factorai/ui';
import { Smartphone } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import type { Go } from '../App';
import { bridge, type PairedHost } from '../lib/bridge';
import { Confirm } from './Confirm';
import { Page, ROW } from './Page';

/** The last folder of a path: what a terminal row is named by. */
const folder = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

const LABEL = 'mb-2 text-xs font-medium uppercase text-muted-foreground';

export function Host({ host, go, back }: { host: PairedHost; go: Go; back: () => void }) {
	const [terminals, setTerminals] = useState<TerminalStatusDto[]>();
	const [confirms, setConfirms] = useState<ConfirmEvent[]>([]);
	const [delegations, setDelegations] = useState<Record<string, Delegation[]>>({});
	const [error, setError] = useState('');
	const answers = host.scopes.includes('answer');
	const client = bridge.client(host.hostId);

	const listDelegations = useCallback(
		(projectId: string) =>
			client.request<DelegationList>('delegations.list', { projectId }).then(
				(l) =>
					setDelegations((d) => ({
						...d,
						[projectId]: l.active.filter((x) => x.status === 'pendingApproval'),
					})),
				() => undefined,
			),
		[client],
	);

	useEffect(() => {
		const fail = (e: unknown) => setError(formatError(e));
		client.request<TerminalStatusDto[]>('terminal.list').then(setTerminals, fail);
		// Older hosts have no list of what waits; the events still bring new ones.
		client.request<ConfirmEvent[]>('agentTerminal.pending').then(setConfirms, () => undefined);
		client.request<Project[]>('project.list').then(
			(ps) => ps.forEach((p) => void listDelegations(p.id)),
			() => undefined,
		);
		const offs = [
			client.on('agentTerminalConfirm', (c) =>
				setConfirms((cs) => [...cs.filter((x) => x.id !== c.id), c]),
			),
			client.on('delegationsChanged', ({ projectId }) => void listDelegations(projectId)),
			client.on('terminalStatus', (s) =>
				setTerminals((ts) => ts?.map((t) => (t.id === s.id ? { ...t, status: s.status } : t))),
			),
			client.on('terminalExit', (x) => setTerminals((ts) => ts?.filter((t) => t.id !== x.id))),
		];
		return () => offs.forEach((off) => off());
	}, [client, listDelegations]);

	const drop = (id: string) => setConfirms((cs) => cs.filter((c) => c.id !== id));
	/** An answer that finds nothing waiting means the desk answered first. */
	const answer = (id: string, f: () => Promise<unknown>) =>
		f().then(
			() => drop(id),
			(e: unknown) =>
				isAppError(e) && e.kind === 'NotFound' ? drop(id) : setError(formatError(e)),
		);
	const pending = Object.values(delegations).flat();
	const waiting = terminals?.filter((t) => t.status === 'waiting_input') ?? [];
	const anything = confirms.length + pending.length + waiting.length > 0;

	return (
		<Page
			title={host.hostName}
			back={back}
			action={
				<IconButton
					size="md"
					className="size-12"
					aria-label="This phone"
					onClick={() => go({ name: 'device', host })}
				>
					<Smartphone />
				</IconButton>
			}
		>
			{error && (
				<p className="mb-2 text-sm text-destructive" role="alert">
					{error}
				</p>
			)}
			{anything && (
				<section className="mb-6" aria-label="Waiting for you">
					<h2 className={LABEL}>Waiting for you</h2>
					<ul className="flex flex-col gap-2">
						{confirms.map((c) => (
							<li key={c.id} className="rounded-md border p-3">
								<p className="text-sm font-medium">
									{c.keys ? 'Press keys on' : 'Run on'} {c.serverName}
									{c.production && <span className="text-destructive"> · production</span>}
								</p>
								<p className="mb-2 break-all font-mono text-xs">{c.command}</p>
								{answers && (
									<div className="flex flex-col gap-2">
										<Confirm
											hostId={host.hostId}
											method="agentTerminal.answer"
											params={{ id: c.id, run: true }}
											label="Run"
											done={() => drop(c.id)}
											onGone={() => drop(c.id)}
										/>
										<Button
											variant="outline"
											className="h-12"
											onClick={() =>
												void answer(c.id, () =>
													client.request('agentTerminal.answer', { id: c.id, run: false }),
												)
											}
										>
											No
										</Button>
									</div>
								)}
							</li>
						))}
						{pending.map((d) => (
							<li key={d.id} className="rounded-md border p-3">
								<p className="text-sm font-medium">Start a {d.agent} session?</p>
								<p className="mb-2 whitespace-pre-wrap break-words text-xs opacity-80">
									{d.prompt}
								</p>
								{answers && (
									<div className="grid grid-cols-2 gap-2">
										{[true, false].map((approve) => (
											<Button
												key={String(approve)}
												variant={approve ? 'default' : 'outline'}
												className="h-12"
												onClick={() =>
													void client.request('delegations.resolve', { id: d.id, approve }).then(
														() => listDelegations(d.projectId),
														(e: unknown) => setError(formatError(e)),
													)
												}
											>
												{approve ? 'Yes' : 'No'}
											</Button>
										))}
									</div>
								)}
							</li>
						))}
						{waiting.map((t) => (
							<li key={t.id}>
								<Button
									variant="outline"
									className={ROW}
									onClick={() => go({ name: 'terminal', host, terminal: t })}
								>
									{t.agent ?? 'Shell'} · {folder(t.cwd)} asks you something
								</Button>
							</li>
						))}
					</ul>
				</section>
			)}
			<h2 className={LABEL}>Terminals</h2>
			{terminals?.length === 0 && <p className="text-sm text-muted-foreground">Nothing running.</p>}
			<ul className="flex flex-col gap-2">
				{terminals?.map((t) => (
					<li key={t.id}>
						<Button
							variant="outline"
							className={ROW}
							onClick={() => go({ name: 'terminal', host, terminal: t })}
						>
							<span className="flex min-w-0 flex-col">
								<span className="truncate">
									{t.agent ?? 'Shell'} · {folder(t.cwd)}
								</span>
								<span className="text-xs opacity-70">{t.status}</span>
							</span>
						</Button>
					</li>
				))}
			</ul>
		</Page>
	);
}
