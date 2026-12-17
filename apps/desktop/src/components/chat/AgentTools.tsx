import { useState } from 'react';
import { useQuery, useMutation } from '@tanstack/react-query';
import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
	DialogFooter,
	Input,
	Switch,
} from '@locus/ui';
import type { ChatProvider, ChatMode, SkillScope } from '@locus/types';
import { cmd } from '@lib/tauri';
import { formatError } from '@lib/errors';
import { queryKeys } from '@lib/queryKeys';

export function localTool(text: string) {
	const command = text.trimStart().split(/\s/, 1)[0]?.toLowerCase();
	return command === '/mcp' || command === '/skills' ? command : undefined;
}

export type ToolSettings = {
	projectId: string;
	folderPath?: string;
	enabledServers: string[];
	status?: Record<string, string>;
	changeServers: (next: string[]) => void;
};

export function AgentTools({
	projectId,
	folderPath,
	provider,
	mode,
	panel,
	enabledServers,
	status,
	changeServers,
	close,
	insert,
}: ToolSettings & {
	provider: ChatProvider;
	mode: ChatMode;
	panel: '/skills' | '/mcp';
	close: () => void;
	insert: (text: string) => boolean;
}) {
	const [tooLong, setTooLong] = useState(false);
	const [filter, setFilter] = useState('');
	const skills = panel === '/skills';
	const scope: SkillScope = { projectId, folderPath, provider };
	const config = useQuery({
		queryKey: queryKeys.agentTools(),
		queryFn: () => cmd.getAgentTools(),
		staleTime: 0,
		retry: false,
	});
	const overrides = config.data?.projects[projectId];
	const installed = useQuery({
		queryKey: ['agentSkills', scope],
		queryFn: () => cmd.listAgentSkills(scope),
		enabled: skills,
		retry: false,
	});
	const read = useMutation({
		mutationFn: (id: string) => cmd.readAgentSkill(scope, id),
		gcTime: 0,
	});
	function add(name: string, body: string) {
		if (insert(`Use the following skill (${name}):\n${body}`)) close();
		else setTooLong(true);
	}
	const choices = [
		...(config.data?.skills ?? [])
			.filter((s) =>
				typeof overrides?.skills[s.name] === 'boolean' ? overrides.skills[s.name] : s.enabled,
			)
			.map((s) => ({ ...s, source: 'Custom' })),
		...(installed.data ?? []),
	].filter((s) =>
		[s.name, s.description, s.source].join(' ').toLowerCase().includes(filter.trim().toLowerCase()),
	);
	const loading = config.isPending || (skills && installed.isPending);
	const error = config.error ?? installed.error ?? read.error;
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) close();
			}}
		>
			<DialogContent className="max-w-xl">
				<DialogTitle>{skills ? 'Skills' : 'MCP servers'}</DialogTitle>
				<DialogDescription>
					{skills
						? 'Choose a skill to add its instructions to your draft. Review them before sending.'
						: 'Adjust enabled servers for this thread. Extended access starts eligible servers automatically. A server may run commands or share data. Connection reports apply only to the last turn.'}
				</DialogDescription>
				{skills && (
					<Input
						aria-label="Search skills"
						placeholder="Search skills"
						value={filter}
						onChange={(e) => setFilter(e.target.value)}
					/>
				)}
				{!skills && provider === 'claude' && (
					<p className="text-sm text-destructive">
						Claude leaves Safe Mode to load trusted servers. Project instructions may apply. Tool
						calls require approval.
					</p>
				)}
				{tooLong && (
					<p role="alert" className="text-sm text-destructive">
						Adding this skill would exceed the 64,000-byte message limit.
					</p>
				)}
				{loading && <p role="status">Loading…</p>}
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{formatError(error)}
					</p>
				)}
				<div className="max-h-[50vh] divide-y overflow-y-auto text-sm">
					{skills ? (
						<>
							{!choices.length && !loading && !error && (
								<p>{filter ? 'No matching skills.' : 'No enabled skills. Add one in Settings.'}</p>
							)}
							{choices.map((s) => (
								<div
									key={'id' in s ? s.id : `custom:${s.name}`}
									className="flex items-center gap-3 py-3"
								>
									<div className="min-w-0 flex-1 wrap-anywhere">
										<p className="font-medium">
											{s.name} <span className="text-xs text-muted-foreground">{s.source}</span>
										</p>
										<p className="text-muted-foreground">{s.description}</p>
									</div>
									<Button
										variant="outline"
										size="sm"
										aria-label={`Add ${s.name} to draft`}
										disabled={read.isPending}
										onClick={() => {
											setTooLong(false);
											if ('id' in s) read.mutate(s.id, { onSuccess: (body) => add(s.name, body) });
											else add(s.name, s.body);
										}}
									>
										Add to draft
									</Button>
								</div>
							))}
						</>
					) : (
						<>
							{config.data?.servers.length === 0 && (
								<p>No MCP servers configured. Add one in Settings.</p>
							)}
							{config.data?.servers.map((server) => {
								const { name, providers, transport } = server;
								const override =
									typeof overrides?.servers[name] === 'boolean'
										? overrides.servers[name]
										: undefined;
								const enabled = override ?? server.enabled;
								const selected = enabledServers.includes(name);
								const reason = !enabled
									? 'Disabled'
									: !(provider === 'codex' || provider === 'claude') ||
										  !providers.includes(provider)
										? 'Unavailable for this agent'
										: provider === 'codex' && mode !== 'full'
											? 'Requires Full Access'
											: provider === 'claude' && mode !== 'auto'
												? 'Requires Auto'
												: null;
								return (
									<div key={name} className="flex items-center gap-3 py-3">
										<div className="min-w-0 flex-1 wrap-anywhere">
											<p className="font-medium">{name}</p>
											<code className="block text-xs">
												{transport === 'http'
													? server.url
													: JSON.stringify([server.command, ...(server.args ?? [])])}
											</code>
											<p className="text-xs text-muted-foreground">
												{override === undefined ? 'Global' : 'Project'} · {transport} ·{' '}
												{reason ?? (selected ? 'Enabled for this thread' : 'Configured')}
												{selected && (
													<span className="block">
														{typeof status?.[name] === 'string'
															? `Last turn · ${status[name]}`
															: 'Connection unverified'}
													</span>
												)}
											</p>
										</div>
										<Switch
											aria-label={name}
											checked={selected}
											disabled={!!reason || config.isFetching || config.isError}
											onCheckedChange={(on) =>
												changeServers(
													on ? [...enabledServers, name] : enabledServers.filter((n) => n !== name),
												)
											}
										/>
									</div>
								);
							})}
						</>
					)}
				</div>
				<DialogFooter>
					<Button variant="outline" onClick={close}>
						Done
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
