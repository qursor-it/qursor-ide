import type { AgentSessionStartEvent } from '@factorai/types';
import { describe, expect, it } from 'vitest';
import { addRequest } from './AgentSessionStarts';

const start = (delegationId: string) =>
	({ delegationId, autoApproved: false, projectId: 'p1' }) as AgentSessionStartEvent;

describe('addRequest', () => {
	it('keeps one request when the core announces a delegation again', () => {
		const once = addRequest([], start('d1'));
		expect(addRequest(once, start('d1'))).toEqual([start('d1')]);
		expect(addRequest(once, start('d2'))).toEqual([start('d1'), start('d2')]);
	});
});
