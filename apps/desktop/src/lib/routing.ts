import type { ChatChoice, ChatProvider, ChatSelection } from '@locus/types';
export type Rule = { model: string; effort: string; max: string };
export type Routing = { smart: boolean; defaults: Partial<Record<ChatProvider, Rule>> };
export type Brief = { provider: ChatProvider; text: string; hint?: string };
export const levels = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];
export function allowed(values: string[], max: string) {
	return max
		? values
				.filter((v) => levels.includes(v) && levels.indexOf(v) <= levels.indexOf(max))
				.sort((a, b) => levels.indexOf(a) - levels.indexOf(b))
		: values;
}
export function route(t: Brief, r: Routing, models: ChatChoice['models']): ChatSelection {
	const rule = r.defaults[t.provider];
	const parts = t.hint?.split(',').map((p) => p.trim()) ?? [];
	const onlyLevel = parts.length === 1 && levels.includes(parts[0]);
	const model = (!onlyLevel && parts[0]) || rule?.model || '';
	const desired =
		(onlyLevel ? parts[0] : parts.slice(1).join(',')) || (model === rule?.model ? rule.effort : '');
	const supported = models.find((m) => m.id === model)?.efforts ?? [];
	const choices = allowed(supported, rule?.max ?? '');
	const effort = rule?.max && !choices.includes(desired) ? (choices.at(-1) ?? '') : desired;
	return { provider: t.provider, model, effort };
}
export function problem(s: ChatSelection, r: Routing, models: ChatChoice['models']) {
	const max = r.defaults[s.provider]?.max;
	const m = models.find((m) => m.id === s.model);
	if (s.model && !m) return 'Model unavailable. Choose another model.';
	if (max && (!s.effort || !allowed(m?.efforts ?? [], max).includes(s.effort)))
		return `Choose a model and reasoning level at or below ${max}.`;
	if (s.effort && !m?.efforts.includes(s.effort))
		return `Choose a model that supports ${s.effort} or change reasoning.`;
	return '';
}
export function planner(r: Routing, catalogs: ChatChoice[], objective: string) {
	const options = catalogs
		.filter((c) => !c.unavailable)
		.map((c) => [
			c.id,
			c.models
				.map((m) => [m.id, allowed(m.efforts, r.defaults[c.id]?.max ?? '')])
				.filter(([, efforts]) => !r.defaults[c.id]?.max || efforts.length),
		]);
	return `Break the following objective into at most eight independent briefs. Reply only with one line per task starting with @codex, @claude, @opencode or @antigravity and a space. Do not execute tasks. ${
		r.smart
			? `Choose the least costly suitable model and reasoning for each task based on complexity. Use @provider(model, effort) or @provider(model) from these available IDs and levels. ${JSON.stringify(options)} `
			: ''
	}Objective: ${objective}`;
}
