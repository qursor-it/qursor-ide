import { Switch } from '@locus/ui';
import { useQueryClient } from '@tanstack/react-query';
import type { Project } from '@locus/types';
import { queryKeys } from '@lib/queryKeys';
import { names, providers, useChatCatalogs } from '@hooks/useChatCatalogs';
import { allowed, levels, type Routing, type Rule } from '@lib/routing';
import { Choice } from '../chat/TeamPlan';
export function RoutingSettings({
	value,
	change,
}: {
	value: Routing;
	change: (r: Routing) => void;
}) {
	const client = useQueryClient();
	const projects = client.getQueryData<Project[]>(queryKeys.projects());
	const project =
		projects?.find((p) => client.getQueryData(['unified-chat', p.id, 'codex', undefined])) ??
		projects?.[0];
	const catalogs = useChatCatalogs(project?.id ?? '');
	return (
		<div className="mt-5 space-y-3 border-t border-border pt-4">
			<div className="flex items-center justify-between gap-4">
				<div>
					<h4 className="font-medium text-sm">Smart routing</h4>
					<p className="text-xs text-muted-foreground">
						Let /team suggest models and reasoning from your available options. Review before
						running.
					</p>
				</div>
				<Switch
					aria-label="Smart routing"
					checked={value.smart}
					onCheckedChange={(smart) => change({ ...value, smart })}
				/>
			</div>
			<h4 className="text-sm font-medium">Subagent defaults</h4>
			<p className="text-xs text-muted-foreground">
				Override a default with @provider(model, effort). Maximum reasoning applies to every
				subagent.
			</p>
			{!project && <p className="text-xs">Add a project to load models.</p>}
			{providers.map((id, i) => {
				const rule = value.defaults[id] ?? { model: '', effort: '', max: '' };
				const models = catalogs[i].data?.models ?? [];
				const opts = (values: string[]) => values.map((id) => ({ id, name: id }));
				const efforts = (model: string, max: string) =>
					allowed(models.find((m) => m.id === model)?.efforts ?? [], max);
				const supported = efforts(rule.model, rule.max);
				const update = (delta: Partial<Rule>) => {
					const next = { ...rule, ...delta };
					const choices = efforts(next.model, next.max);
					if (!next.effort || !choices.includes(next.effort))
						next.effort = next.max ? (choices.at(-1) ?? '') : '';
					change({ ...value, defaults: { ...value.defaults, [id]: next } });
				};
				return (
					<section key={id} className="rounded-md border border-border p-3 space-y-2">
						<h5 className="text-sm font-medium">{names[id]}</h5>
						<div className="grid gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)_minmax(0,1fr)] [&_[role=combobox]]:w-full [&_[role=combobox]]:max-w-full">
							<div className="grid min-w-0 gap-1">
								<span className="text-xs text-muted-foreground">Model</span>
								<Choice
									label={`${names[id]} model`}
									value={rule.model}
									options={[{ id: '', name: 'Provider default' }, ...models.filter((m) => m.id)]}
									change={(model) => update({ model, effort: '' })}
								/>
							</div>
							<div className="grid min-w-0 gap-1">
								<span className="text-xs text-muted-foreground">Reasoning</span>
								<Choice
									label={`${names[id]} reasoning`}
									value={rule.effort}
									options={[
										...(rule.max && supported.length
											? []
											: [{ id: '', name: rule.max ? 'Choose model' : 'Default' }]),
										...opts(supported),
									]}
									change={(effort) => update({ effort })}
								/>
							</div>
							<div className="grid min-w-0 gap-1">
								<span className="text-xs text-muted-foreground">Maximum</span>
								<Choice
									label={`${names[id]} maximum`}
									value={rule.max}
									options={[
										{ id: '', name: 'No limit' },
										...opts(
											levels.filter(
												(v) => models.some((m) => m.efforts.includes(v)) || v === rule.max,
											),
										),
									]}
									change={(max) => update({ max })}
								/>
							</div>
						</div>
						{catalogs[i].data?.error ? (
							<p className="text-xs text-muted-foreground">Provider unavailable</p>
						) : rule.max && !supported.length ? (
							<p className="text-xs text-destructive">
								Choose a model supporting reasoning at or below {rule.max} before running.
							</p>
						) : null}
					</section>
				);
			})}
		</div>
	);
}
