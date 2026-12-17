import { ChatAccess } from '../chat/ChatApprovals';
import type { AgentId, ClaudeCliStatus } from '@locus/types';
import { Button, Input, SettingRow } from '@locus/ui';
import { useQueries } from '@tanstack/react-query';
import { Check, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { AgentMark } from '@components/layout/AgentMark';
import { AGENTS } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { binaryOverride } from '@lib/settingsDraft';
import { cmd, pickFile } from '@lib/tauri';

/** One probed path and what came back, so a stale answer can never be shown
 *  against a path you have since edited. */
export interface BinaryProbe {
	/** The trimmed text this answer is about. */
	path: string;
	status: ClaudeCliStatus;
}

/** Which draft field and which SQLite key hold each agent's override — one of
 *  each per agent, mirroring one `SettingKey` variant per agent in Rust (F30). */
export const BINARY_KEY: Record<AgentId, 'claudeBinary' | 'codexBinary' | 'opencodeBinary'> = {
	claude: 'claudeBinary',
	codex: 'codexBinary',
	opencode: 'opencodeBinary',
};

interface AgentsSectionProps {
	/** Each override field's text, verbatim — the parent's draft owns it. */
	values: Record<AgentId, string>;
	onChange: (agent: AgentId, next: string) => void;
	/** The last probe per agent, or null when nothing has been checked. Held by
	 *  the parent because Save consults it: a path known to be bad disables the
	 *  button. */
	probes: Partial<Record<AgentId, BinaryProbe | null>>;
	onProbed: (agent: AgentId, probe: BinaryProbe | null) => void;
}

/**
 * Which agents this machine has, and the overrides that pin them (F11, F30).
 *
 * One card per agent in the registry, each the Claude section as it was —
 * the read-only detected row reports the **effective** binary, override
 * included, so this page and the spawn path can never name different ones.
 * **Only the binaries.** Which agent a project runs is a property of its
 * profile (ADR-0061), so that choice lives in the Profiles section and the
 * project menu, not here.
 */
export function AgentsSection({ values, onChange, probes, onProbed }: AgentsSectionProps) {
	const [selected, select] = useState<AgentId>(
		() => AGENTS.find((a) => binaryOverride(values[a.id]))?.id ?? 'claude',
	);
	const detected = useQueries({
		queries: AGENTS.map(({ id }) => ({
			queryKey: queryKeys.agentCli(id),
			queryFn: () => cmd.checkAgentCli(id),
			// A shell probe and a `--version` spawn; not something to repeat while
			// somebody reads the row.
			staleTime: Number.POSITIVE_INFINITY,
			retry: false,
		})),
	});

	return (
		<div>
			<ChatAccess settings />
			<h3 className="text-sm font-medium">Agent connections</h3>
			<p className="mb-3 text-xs text-muted-foreground">
				Select an agent to check its installation or set the executable path.
			</p>
			<div className="grid grid-cols-[repeat(auto-fit,minmax(min(9rem,100%),1fr))] gap-3">
				{AGENTS.map(({ id, name, binary }, i) => {
					const status = detected[i]?.data;
					const unsupported = id === 'opencode' && status?.binaryPath && !status.installed;
					const invalid =
						probes[id]?.path === binaryOverride(values[id]) && !probes[id]?.status.installed;
					return (
						<div key={id} data-testid={`settings-agent-${id}`}>
							<Button
								variant="outline"
								type="button"
								className="h-auto w-full flex-col items-stretch rounded-xl p-3 text-left hover:bg-primary/5 hover:text-foreground aria-pressed:border-primary aria-pressed:ring-1 aria-pressed:ring-primary"
								aria-pressed={selected === id}
								data-testid={`settings-agent-${id}-toggle`}
								onClick={() => select(id)}
							>
								<span className="flex items-center justify-center gap-2 rounded-md bg-primary/5 py-5 font-mono">
									<AgentMark agent={id} aria-hidden />
									{binary} &gt;_
								</span>
								<span className="flex items-center justify-between">
									{name}
									{selected === id && <Check className="text-primary" />}
								</span>
								<span
									data-testid={`settings-agent-${id}-badge`}
									className={
										invalid
											? 'text-destructive text-xs'
											: status?.installed
												? 'text-status-working text-xs'
												: 'text-muted-foreground text-xs'
									}
								>
									{invalid
										? 'Invalid override'
										: detected[i]?.isFetching
											? 'Checking...'
											: status?.installed
												? 'Active'
												: unsupported
													? 'Requires 1.x'
													: 'Not detected'}
								</span>
							</Button>
						</div>
					);
				})}
			</div>
			{AGENTS.map(
				({ id, name, binary }, i) =>
					selected === id && (
						<AgentCard
							key={id}
							agent={id}
							name={name}
							binary={binary}
							detected={detected[i]?.data}
							pending={detected[i]?.isFetching ?? false}
							refresh={() => void detected[i]?.refetch()}
							value={values[id]}
							onChange={(next) => onChange(id, next)}
							probe={probes[id] ?? null}
							onProbed={(probe) => onProbed(id, probe)}
						/>
					),
			)}
		</div>
	);
}

function AgentCard({
	refresh,
	agent,
	name,
	binary,
	detected,
	pending,
	value,
	onChange,
	probe,
	onProbed,
}: {
	refresh: () => void;
	agent: AgentId;
	name: string;
	binary: string;
	detected: ClaudeCliStatus | undefined;
	pending: boolean;
	value: string;
	onChange: (next: string) => void;
	probe: BinaryProbe | null;
	onProbed: (probe: BinaryProbe | null) => void;
}) {
	const [checking, setChecking] = useState(false);
	const [browseError, setBrowseError] = useState(false);
	async function browse() {
		setBrowseError(false);
		try {
			const path = await pickFile(`Choose ${name} executable`);
			if (path) {
				onChange(path);
				await probeOnBlur(path, true);
			}
		} catch {
			setBrowseError(true);
		}
	}
	async function probeOnBlur(input = value, force = false) {
		const path = binaryOverride(input);
		// Nothing to check: an empty field means "keep probing", which is a valid
		// state and not a path that can fail.
		if (!path) {
			onProbed(null);
			return;
		}
		if (!force && probe?.path === path) return;
		setChecking(true);
		try {
			onProbed({ path, status: await cmd.validateAgentBinary(agent, path) });
		} catch {
			// The probe itself failing is indistinguishable from the path being
			// unusable, as far as this field is concerned.
			onProbed({ path, status: { installed: false, binaryPath: null, version: null } });
		} finally {
			setChecking(false);
		}
	}

	const current = binaryOverride(value);
	// Only ever shown for the path in the box, so an edit blanks the feedback
	// rather than leaving an answer about something else on screen.
	const answer = probe && probe.path === current ? probe.status : null;
	const inputId = `settings-${agent}-binary`;
	return (
		<section className="mt-4">
			<h3 className="settings-caption">{name}</h3>
			<div className="divide-y divide-border">
				<SettingRow
					label="Detected binary"
					description={
						pending
							? 'Looking…'
							: detected?.installed
								? 'Resolved when a session starts, so running sessions are unaffected.'
								: `No ${binary} binary found. Sessions with ${name} cannot start until there is one.`
					}
					stacked
				>
					{detected?.installed ? (
						<p className="break-all font-mono text-secondary-foreground text-xs">
							{detected.binaryPath}
							{detected.version ? (
								<span className="text-muted-foreground"> · {detected.version}</span>
							) : (
								<span className="text-muted-foreground"> · version unknown</span>
							)}
						</p>
					) : (
						!pending && (
							<p className="flex items-center gap-1.5 text-destructive text-xs">
								<TriangleAlert className="size-3.5 shrink-0" aria-hidden />
								Not found
							</p>
						)
					)}
				</SettingRow>

				<SettingRow
					label="Override path"
					htmlFor={inputId}
					description="Leave empty to keep auto-detecting. A path here is used as-is, for the next session you start."
					stacked
				>
					<div className="flex gap-2">
						<Input
							id={inputId}
							data-testid={inputId}
							// **Empty, with the detected path as the placeholder.** Prefilling it
							// would silently turn auto-detection into a pinned path the first
							// time Save was pressed for any unrelated reason — and then the day
							// the binary moves, the app points at a path that no longer exists
							// while the probe that would have found it is being overridden by a
							// value nobody chose. Unset is a real state and it means "keep
							// probing".
							placeholder={detected?.binaryPath ?? `/path/to/${binary}`}
							spellCheck={false}
							autoComplete="off"
							className="font-mono text-xs"
							value={value}
							onChange={(e) => onChange(e.target.value)}
							onBlur={() => void probeOnBlur()}
						/>
						<Button variant="outline" onClick={() => void browse()}>
							Browse...
						</Button>
					</div>
					{browseError && (
						<p role="alert" className="text-destructive text-xs">
							Could not open the file picker.
						</p>
					)}
					{checking && <p className="text-muted-foreground text-xs">Checking…</p>}
					{!checking && answer && !answer.installed && (
						<p data-testid={`${inputId}-error`} className="text-destructive text-xs">
							Nothing runnable at that path.
						</p>
					)}
					{!checking && answer?.installed && (
						<p className="flex items-center gap-1.5 text-primary text-xs">
							<Check className="size-3.5 shrink-0" aria-hidden />
							{answer.version ? `${binary} ${answer.version}` : 'Found, but it reported no version'}
						</p>
					)}
				</SettingRow>
				<SettingRow
					label="Installation check"
					description="Check the version without starting a session."
				>
					<Button
						variant="outline"
						size="sm"
						disabled={checking || pending}
						onClick={() => (current ? void probeOnBlur(value, true) : refresh())}
					>
						Check again
					</Button>
				</SettingRow>
			</div>
		</section>
	);
}
