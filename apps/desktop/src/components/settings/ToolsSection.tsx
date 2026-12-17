import {
	Button,
	Checkbox,
	Label,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	Input,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	Switch,
	Textarea,
} from '@locus/ui';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { useSettingsModal } from '@hooks/useSettingsModal';
import { formatError } from '@lib/errors';
import { cmd } from '@lib/tauri';
import { queryKeys } from '@lib/queryKeys';
import type { Project, AgentToolsConfig, AgentSkill, McpServer } from '@locus/types';

export function ProjectToolsDialog({
	project,
	onClose,
}: {
	project: Project;
	onClose: () => void;
}) {
	const settings = useSettingsModal();
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open) onClose();
			}}
		>
			<DialogContent className="max-h-[85vh] max-w-xl overflow-y-auto">
				<DialogHeader>
					<DialogTitle>Tools for {project.displayName}</DialogTitle>
					<DialogDescription>
						Inherit follows Settings. On and Off override it for this project. Changes save
						immediately.
					</DialogDescription>
				</DialogHeader>
				<ToolsSection projectId={project.id} />
				<DialogFooter>
					<Button
						variant="outline"
						onClick={() => {
							onClose();
							settings.open('tools');
						}}
					>
						Manage tools
					</Button>
					<Button onClick={onClose}>Done</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function parseArgs(raw: string): string[] {
	let value: unknown;
	try {
		value = JSON.parse(raw);
	} catch {
		throw new Error('Invalid JSON in arguments.');
	}
	if (!Array.isArray(value) || !value.every((arg) => typeof arg === 'string'))
		throw new Error('Use a JSON array of strings for arguments.');
	return value;
}

type Kind = 'servers' | 'skills';
type Editor = { kind: Kind; item?: McpServer | AgentSkill; removing?: boolean };
const labels = { servers: 'MCP server', skills: 'skill' };
const providers = ['codex', 'claude'] as const;

function Warning() {
	return (
		<p className="settings-note flex gap-2 text-xs">
			<TriangleAlert className="size-4 shrink-0" />
			Extended access starts enabled servers automatically. Only enable tools you trust. MCP servers
			require Claude Auto or Codex Full Access and can run commands outside the sandbox. Never enter
			credentials.
		</p>
	);
}

export function ToolsSection({ projectId }: { projectId?: string }) {
	const client = useQueryClient();
	const [editor, setEditor] = useState<Editor | null>(null);
	const queryKey = queryKeys.agentTools();
	const query = useQuery({ queryKey, queryFn: () => cmd.getAgentTools(), retry: false });
	const save = useMutation({
		mutationFn: (config: AgentToolsConfig) => cmd.setAgentTools(config),
		onSuccess: (_, config) => {
			client.setQueryData(queryKey, config);
			setEditor(null);
		},
	});
	if (query.isPending) return <p>Loading tools…</p>;
	if (query.isError) return <p role="alert">{formatError(query.error)}</p>;
	const config = query.data;
	const error = save.isError && (
		<p role="alert" className="text-sm text-destructive">
			{formatError(save.error)}
		</p>
	);
	function open(next: Editor | null) {
		save.reset();
		setEditor(next);
	}
	return (
		<div className="space-y-5 text-sm">
			{!projectId && (
				<p className="text-muted-foreground">
					Manage MCP servers and custom skills for Codex and Claude. Project overrides take
					precedence. Tool changes save separately from other settings.
				</p>
			)}
			<Warning />
			{!editor && error}
			{(['servers', 'skills'] as const).map((kind) => (
				<section key={kind}>
					<div className="mb-2 flex items-center justify-between">
						<h3 className="font-medium">{kind === 'servers' ? 'MCP servers' : 'Custom skills'}</h3>
						{!projectId && (
							<Button size="sm" variant="outline" onClick={() => open({ kind })}>
								<Plus />
								Add {labels[kind]}
							</Button>
						)}
					</div>
					{config[kind].length === 0 ? (
						<p className="py-2 text-xs text-muted-foreground">
							{kind === 'servers' ? 'No MCP servers configured.' : 'No custom skills yet.'}
						</p>
					) : (
						<ul className="divide-y rounded-xl border px-3">
							{config[kind].map((item) => {
								const { name, enabled } = item;
								const override = projectId ? config.projects[projectId]?.[kind][name] : undefined;
								return (
									<li key={name} className="flex items-center gap-2 py-3">
										<div className="min-w-0 flex-1">
											<p className="truncate font-medium">{name}</p>
											<p className="line-clamp-2 text-xs break-all text-muted-foreground">
												{'transport' in item
													? [
															item.providers.join(', '),
															item.url ?? [item.command, ...(item.args ?? [])].join(' '),
														].join(' · ')
													: item.description}
											</p>
										</div>
										{projectId ? (
											<Select
												disabled={save.isPending}
												value={override === true ? 'on' : override === false ? 'off' : 'inherit'}
												onValueChange={(value) => {
													const next = structuredClone(config);
													const overrides = (next.projects[projectId] ??= {
														servers: {},
														skills: {},
													});
													if (value === 'inherit') delete overrides[kind][name];
													else overrides[kind] = { ...overrides[kind], [name]: value === 'on' };
													if (
														!Object.keys(overrides.servers).length &&
														!Object.keys(overrides.skills).length
													)
														delete next.projects[projectId];
													save.mutate(next);
												}}
											>
												<SelectTrigger aria-label={`${name} project setting`} className="w-36">
													<SelectValue />
												</SelectTrigger>
												<SelectContent>
													<SelectItem value="inherit">
														Inherit ({enabled ? 'On' : 'Off'})
													</SelectItem>
													<SelectItem value="on">On</SelectItem>
													<SelectItem value="off">Off</SelectItem>
												</SelectContent>
											</Select>
										) : (
											<>
												<Switch
													aria-label={`Enable ${name}`}
													checked={enabled}
													disabled={save.isPending}
													onCheckedChange={(value) => {
														const next = structuredClone(config);
														const target = next[kind].find(
															(entry) => entry.name.toLowerCase() === name.toLowerCase(),
														);
														if (target) target.enabled = value;
														save.mutate(next);
													}}
												/>
												<Button
													size="sm"
													variant="ghost"
													disabled={save.isPending}
													onClick={() => open({ kind, item })}
												>
													Edit
												</Button>
												<Button
													size="sm"
													variant="ghost"
													disabled={save.isPending}
													onClick={() => open({ kind, item, removing: true })}
												>
													Remove
												</Button>
											</>
										)}
									</li>
								);
							})}
						</ul>
					)}
				</section>
			))}
			{editor && (
				<ToolEditor
					editor={editor}
					config={config}
					busy={save.isPending}
					close={() => open(null)}
					submit={save.mutate}
					error={error}
				/>
			)}
		</div>
	);
}

function ToolEditor({
	editor,
	config,
	busy,
	close,
	submit,
	error,
}: {
	editor: Editor;
	config: AgentToolsConfig;
	busy: boolean;
	close: () => void;
	submit: (config: AgentToolsConfig) => void;
	error: React.ReactNode;
}) {
	const { kind, item, removing } = editor;
	const server = item && 'transport' in item ? item : undefined;
	const skill = item && 'body' in item ? item : undefined;
	const [transport, setTransport] = useState(server?.transport ?? 'stdio');
	const [invalid, setInvalid] = useState('');
	const label = labels[kind];
	function apply(form: FormData) {
		const next = structuredClone(config);
		const name = String(form.get('name') ?? '').trim();
		const index = item
			? next[kind].findIndex((entry) => entry.name === item.name)
			: next[kind].length;
		if (item) {
			if (index < 0) throw new Error('Tool no longer exists.');
			if (removing) {
				next[kind].splice(index, 1);
				for (const project of Object.values(next.projects)) delete project[kind][item.name];
				submit(next);
				return;
			}
		} else if (config[kind].some((entry) => entry.name === name))
			throw new Error('This name is already in use.');
		const enabled = form.has('enabled');
		if (kind === 'servers') {
			const selected = providers.filter((id) => form.has(id));
			if (!selected.length) throw new Error('Choose at least one provider.');
			const value: McpServer = { name, enabled, providers: selected, transport };
			if (transport === 'stdio') {
				value.command = String(form.get('command')).trim();
				value.args = parseArgs(String(form.get('args') || '[]'));
			} else {
				value.url = String(form.get('url')).trim();
				const url = new URL(value.url);
				if (
					(url.protocol !== 'https:' &&
						!(
							url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
						)) ||
					url.username ||
					url.password ||
					/[?#]/.test(value.url)
				)
					throw new Error('Use HTTPS or local HTTP without credentials, query or fragment.');
			}
			next.servers[index] = value;
		} else {
			const value = {
				name,
				enabled,
				description: String(form.get('description')).trim(),
				body: String(form.get('body')).trim(),
			};
			next.skills[index] = value;
		}
		submit(next);
	}
	return (
		<Dialog
			open
			onOpenChange={(open) => {
				if (!open && !busy) close();
			}}
		>
			<DialogContent
				className="max-h-[90vh] overflow-y-auto"
				onInteractOutside={(event) => event.preventDefault()}
			>
				<DialogHeader>
					<DialogTitle>
						{removing ? `Remove ${item?.name}?` : `${item ? 'Edit' : 'Add'} ${label}`}
					</DialogTitle>
					<DialogDescription>
						{removing
							? 'This also removes all project overrides for this tool.'
							: item
								? 'Changes also apply to projects that enabled this tool.'
								: 'New tools are off by default.'}
					</DialogDescription>
				</DialogHeader>
				<form
					className="space-y-3 text-sm"
					onSubmit={(event) => {
						event.preventDefault();
						setInvalid('');
						try {
							apply(new FormData(event.currentTarget));
						} catch (reason) {
							setInvalid(formatError(reason));
						}
					}}
				>
					{!removing && (
						<>
							<Label className="block space-y-1.5">
								Name
								<Input
									name="name"
									required
									readOnly={!!item}
									defaultValue={item?.name}
									maxLength={64}
									pattern="[A-Za-z0-9_\-]+"
									title="Use letters, digits, underscores or hyphens."
								/>
							</Label>
							{kind === 'servers' ? (
								<>
									<fieldset className="flex gap-4">
										<legend>Providers</legend>
										{providers.map((id) => (
											<Label key={id} className="flex items-center gap-2">
												<Checkbox
													name={id}
													defaultChecked={server?.providers.includes(id) ?? true}
												/>
												{id === 'codex' ? 'Codex' : 'Claude'}
											</Label>
										))}
									</fieldset>
									<Select
										value={transport}
										onValueChange={(value) => setTransport(value === 'http' ? 'http' : 'stdio')}
									>
										<SelectTrigger aria-label="Transport">
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value="stdio">Local command (stdio)</SelectItem>
											<SelectItem value="http">Remote URL (HTTP)</SelectItem>
										</SelectContent>
									</Select>
									{transport === 'stdio' ? (
										<>
											<Label className="block space-y-1.5">
												Command
												<Input
													name="command"
													required
													defaultValue={server?.command}
													placeholder="npx"
												/>
											</Label>
											<Label className="block space-y-1.5">
												Arguments (JSON array)
												<Input
													className="font-mono"
													name="args"
													defaultValue={JSON.stringify(server?.args ?? [])}
												/>
											</Label>
										</>
									) : (
										<Label className="block space-y-1.5">
											Server URL
											<Input
												name="url"
												required
												type="url"
												defaultValue={server?.url}
												placeholder="https://example.com/mcp"
											/>
										</Label>
									)}
								</>
							) : (
								<>
									<Label className="block space-y-1.5">
										Description
										<Input name="description" required defaultValue={skill?.description} />
									</Label>
									<Label className="block space-y-1.5">
										Instructions
										<Textarea
											className="min-h-36"
											name="body"
											required
											defaultValue={skill?.body}
										/>
									</Label>
								</>
							)}
							<Warning />
							<Label className="flex items-center gap-2">
								<Switch name="enabled" defaultChecked={item?.enabled ?? false} />
								Enable by default
							</Label>
						</>
					)}
					{invalid ? (
						<p role="alert" className="text-destructive">
							{invalid}
						</p>
					) : (
						error
					)}
					<DialogFooter>
						<Button type="button" disabled={busy} variant="outline" onClick={close}>
							Cancel
						</Button>
						<Button disabled={busy} variant={removing ? 'destructive' : 'default'} type="submit">
							{removing ? 'Remove' : `Save ${label}`}
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}
