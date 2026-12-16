import { route, problem, allowed, type Brief, type Routing } from '@lib/routing';
import { useState } from 'react';
import { useWorktrees } from '@hooks/useWorktrees';
import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
	DialogFooter,
	Textarea,
	Select,
	SelectTrigger,
	SelectValue,
	SelectItem,
	SelectContent,
} from '@locus/ui';
import type { ChatChoice, Project, ChatProvider } from '@locus/types';
import type { TeamJob } from './teamJobs';
export function Choice({
	label,
	value,
	options,
	change,
}: {
	label: string;
	value: string;
	options: { id: string; name: string }[];
	change: (v: string) => void;
}) {
	return (
		<Select value={value || '__default'} onValueChange={(v) => change(v === '__default' ? '' : v)}>
			<SelectTrigger className="h-8 w-auto max-w-52 text-xs" aria-label={label}>
				<SelectValue placeholder={label} />
			</SelectTrigger>
			<SelectContent>
				{options.map((o) => (
					<SelectItem key={o.id} value={o.id || '__default'}>
						{o.name}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}
export function TeamPlan({
	tasks,
	routing,
	project,
	catalogs,
	limit,
	onStart,
	onCancel,
	checkoutPath,
}: {
	tasks: Brief[];
	routing: Routing;
	project: Project;
	catalogs: ChatChoice[];
	limit: number;
	onStart: (jobs: TeamJob[]) => void;
	onCancel: () => void;
	checkoutPath?: string;
}) {
	const trees = useWorktrees(project.id.startsWith('folder-') ? null : project.realPath);
	const [jobs, set] = useState<(TeamJob & { id: string })[]>(() =>
		tasks.map((t) => ({
			id: crypto.randomUUID(),
			text: t.text,
			selection: route(t, routing, catalogs.find((c) => c.id === t.provider)?.models ?? []),
			mode: 'auto',
			checkoutPath,
		})),
	);
	const valid =
		jobs.length > 0 &&
		jobs.length <= 8 &&
		jobs.every((j) => {
			const c = catalogs.find((c) => c.id === j.selection.provider);
			return (
				c &&
				!c.unavailable &&
				!problem(j.selection, routing, c.models) &&
				j.text.trim() &&
				new TextEncoder().encode(j.text).length <= 64000 &&
				(j.selection.provider !== 'opencode' || !!j.selection.model)
			);
		});
	return (
		<Dialog
			open
			onOpenChange={(v) => {
				if (!v) onCancel();
			}}
		>
			<DialogContent className="max-w-3xl">
				<DialogTitle>Review team</DialogTitle>
				<DialogDescription>
					Each agent receives only its brief. Up to {limit} run together. Auto tasks in the same
					folder run one at a time. Review each task before sending.
				</DialogDescription>
				<div className="max-h-[55vh] space-y-3 overflow-auto">
					{jobs.map((j, i) => {
						const c = catalogs.find((c) => c.id === j.selection.provider);
						const model = c?.models.find((m) => m.id === j.selection.model);
						const max = routing.defaults[j.selection.provider]?.max ?? '';
						const issue = problem(j.selection, routing, c?.models ?? []);
						const update = (change: Partial<TeamJob>) =>
							set((prev) => prev.map((job, n) => (i === n ? { ...job, ...change } : job)));
						return (
							<section className="space-y-2 rounded-md border border-border p-3" key={j.id}>
								<div className="flex flex-wrap items-center gap-1">
									<Choice
										label="Task provider"
										options={catalogs}
										value={j.selection.provider}
										change={(v) =>
											update({
												selection: route(
													{ provider: v as ChatProvider, text: '' },
													routing,
													catalogs.find((c) => c.id === v)?.models ?? [],
												),
											})
										}
									/>
									<Choice
										label="Task model"
										options={[
											{
												id: '',
												name:
													j.selection.provider === 'opencode' ? 'Choose Go model' : 'Default model',
											},
											...(c?.models ?? []),
										]}
										value={j.selection.model}
										change={(model) =>
											update({
												selection: {
													...j.selection,
													model,
													effort: allowed(
														c?.models.find((m) => m.id === model)?.efforts ?? [],
														max,
													).includes(j.selection.effort)
														? j.selection.effort
														: max
															? (allowed(
																	c?.models.find((m) => m.id === model)?.efforts ?? [],
																	max,
																).at(-1) ?? '')
															: '',
												},
											})
										}
									/>
									{!!model?.efforts.length && (
										<Choice
											label="Task reasoning"
											options={[
												...(max ? [] : [{ id: '', name: 'Default reasoning' }]),
												...allowed(model.efforts, max).map((id) => ({ id, name: id })),
											]}
											value={j.selection.effort}
											change={(effort) => update({ selection: { ...j.selection, effort } })}
										/>
									)}
									<Choice
										label="Task mode"
										value={j.mode}
										options={[
											{ id: 'auto', name: 'Auto' },
											{ id: 'plan', name: 'Plan' },
										]}
										change={(v) => update({ mode: v === 'plan' ? 'plan' : 'auto' })}
									/>
									<Choice
										label="Task checkout"
										options={[
											{ id: '', name: 'Project folder' },
											...trees
												.filter((w) => w.exists && !w.prunable && w.path !== project.realPath)
												.map((w) => ({ id: w.path, name: w.branch ?? w.path })),
										]}
										value={j.checkoutPath ?? ''}
										change={(path) => update({ checkoutPath: path || undefined })}
									/>
								</div>
								{max && <p className="text-xs text-muted-foreground">Maximum reasoning · {max}</p>}
								{issue && (
									<p role="alert" className="text-xs text-destructive">
										{issue}
									</p>
								)}
								{c?.unavailable && (
									<p role="alert" className="text-xs text-destructive">
										{c.unavailable}
									</p>
								)}
								<Textarea
									aria-label="Task brief"
									className="min-h-16 font-mono text-xs"
									value={j.text}
									onChange={(e) => update({ text: e.target.value })}
								/>
							</section>
						);
					})}
				</div>
				{jobs.length > 8 && <p role="alert">Use up to eight tasks at a time.</p>}
				<DialogFooter>
					<Button variant="outline" onClick={onCancel}>
						Cancel
					</Button>
					<Button disabled={!valid} onClick={() => onStart(jobs)}>
						Run team
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
