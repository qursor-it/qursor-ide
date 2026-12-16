import { it, expect } from 'vitest';
import { route, problem, planner, type Routing } from './routing';
import { parseTeam } from '../components/chat/teamJobs';
const r: Routing = {
	smart: false,
	defaults: { codex: { model: 'one', effort: 'low', max: 'medium' } },
};
const models = [
	{ id: 'one', name: 'One', efforts: ['low', 'medium', 'high'] },
	{ id: 'two', name: 'Two', efforts: ['high'] },
];
it('applies explicit model and level before defaults and refuses an unverifiable cap', () => {
	const [a, b, c] = parseTeam('@codex(high) A\n@codex(two, high) B\n@claude(sonnet) C');
	expect(route(a, r, models)).toMatchObject({ model: 'one', effort: 'medium' });
	expect(problem(route(b, r, models), r, models)).toContain('medium');
	expect(route(c, r, [])).toMatchObject({ model: 'sonnet', effort: '' });
	expect(problem({ provider: 'codex', model: 'one', effort: 'high' }, r, models)).toContain(
		'medium',
	);
});
it('keeps catalog information local unless enabled', () => {
	const catalog = [{ id: 'codex' as const, name: 'Codex', models, unavailable: null }];
	expect(planner(r, catalog, 'test')).not.toContain('"one"');
	const prompt = planner({ ...r, smart: true }, catalog, 'test');
	expect(prompt).toContain('"one"');
	expect(prompt).not.toContain('"two"');
	expect(prompt).not.toContain('"high"');
});
