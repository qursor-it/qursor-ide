import { describeDelegation, footerDelegates } from '@components/session/Delegations';
import type { Delegation } from '@locus/types';
import { describe, expect, it } from 'vitest';

describe('describeDelegation', () => {
	it('waits on the human before it starts', () => {
		expect(describeDelegation('pendingApproval', undefined).label).toBe('Awaiting your approval');
	});

	it('reads as starting until its PTY reports', () => {
		expect(describeDelegation('starting', 'working').label).toBe('Starting');
		expect(describeDelegation('running', undefined).label).toBe('Starting');
	});

	it('takes the live PTY state once running', () => {
		expect(describeDelegation('running', 'working')).toMatchObject({
			label: 'Working',
			dot: 'working',
		});
		expect(describeDelegation('running', 'waiting_input').label).toBe('Needs you');
		expect(describeDelegation('running', 'unknown')).toMatchObject({
			label: 'Running',
			dot: 'unknown',
		});
	});
});

describe('footerDelegates', () => {
	const mk = (id: string, parentSessionId: string): Delegation => ({
		id,
		parentSessionId,
		sessionId: id,
		projectId: 'p',
		agent: 'opencode',
		prompt: id,
		status: 'running',
		createdAt: 0,
	});
	const [a, b, other] = [mk('a', 'P'), mk('b', 'P'), mk('c', 'Q')];

	it('shows the open session its own children, ignoring other parents', () => {
		expect(footerDelegates([a, b, other], 'P')).toEqual([a, b]);
	});

	it('shows a delegate its siblings, itself included', () => {
		expect(footerDelegates([a, b, other], 'a')).toEqual([a, b]);
	});

	it('shows nothing for an unrelated or missing session', () => {
		expect(footerDelegates([a, b, other], 'zzz')).toEqual([]);
		expect(footerDelegates([a, b, other], undefined)).toEqual([]);
	});
});
