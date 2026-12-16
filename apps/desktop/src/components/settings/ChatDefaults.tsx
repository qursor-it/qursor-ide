import { RoutingSettings } from './RoutingSettings';
import { useQueryClient, useIsFetching } from '@tanstack/react-query';
import type { SettingsValues } from '@lib/settingsDraft';
import { Button, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@locus/ui';
const providers = {
	recent: 'Last used',
	claude: 'Claude Code',
	codex: 'Codex',
	opencode: 'OpenCode Go',
	antigravity: 'Antigravity',
};
type Key = 'routing' | 'chatProvider' | 'delegateProvider' | 'parallelDelegates';
export function ChatDefaults({
	draft,
	set,
}: {
	draft: SettingsValues;
	set: <K extends Key>(key: K, value: SettingsValues[K]) => void;
}) {
	const client = useQueryClient();
	const filters = { queryKey: ['unified-chat'] };
	const refreshing = useIsFetching(filters) > 0;
	return (
		<section className="mb-6">
			<h3 className="font-medium text-sm">Chat and subagents</h3>
			<p className="mt-1 mb-3 text-muted-foreground text-xs">
				Defaults apply to new chats and tasks. Each task starts in Auto mode.
			</p>
			<div className="grid gap-3 sm:grid-cols-3">
				{(['chatProvider', 'delegateProvider', 'parallelDelegates'] as const).map((key) => {
					const label = {
						chatProvider: 'Main agent',
						delegateProvider: 'Subagent',
						parallelDelegates: 'Parallel subagents',
					}[key];
					return (
						<div key={key} className="min-w-0 space-y-1.5">
							<span className="text-muted-foreground text-xs">{label}</span>
							<Select
								value={String(draft[key])}
								onValueChange={(value) => {
									if (key === 'parallelDelegates') set(key, Number(value));
									else if (Object.hasOwn(providers, value))
										set(key, value as keyof typeof providers);
								}}
							>
								<SelectTrigger aria-label={label} className="w-full">
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{key === 'parallelDelegates'
										? [1, 2, 3, 4, 5, 6, 7, 8].map((n) => (
												<SelectItem key={n} value={String(n)}>
													{n}
												</SelectItem>
											))
										: Object.entries(providers).map(([id, name]) => (
												<SelectItem key={id} value={id}>
													{name}
												</SelectItem>
											))}
								</SelectContent>
							</Select>
						</div>
					);
				})}
			</div>
			<Button
				className="mt-3"
				variant="outline"
				size="sm"
				disabled={refreshing}
				onClick={() => void client.resetQueries(filters)}
			>
				{refreshing ? 'Checking providers…' : 'Refresh providers and models'}
			</Button>
			<RoutingSettings value={draft.routing} change={(v) => set('routing', v)} />
		</section>
	);
}
