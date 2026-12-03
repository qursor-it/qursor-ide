import type { AgentSessionStartEvent } from '@factorai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	resolve: (() => Promise.resolve(null)) as (id: string, approve: boolean) => Promise<unknown>,
	toasts: [] as string[],
	errors: [] as string[],
}));

vi.mock('@factorai/ui', async (original) => ({
	...(await original<typeof import('@factorai/ui')>()),
	toast: (text: string) => void h.toasts.push(text),
}));
vi.mock('@lib/errorNotice', () => ({
	showErrorNotice: (text: string) => void h.errors.push(text),
}));
vi.mock('@lib/tauri', async (original) => ({
	...(await original<typeof import('@lib/tauri')>()),
	cmd: { resolveDelegation: (id: string, approve: boolean) => h.resolve(id, approve) },
}));

import { addRequest, resolveRequest } from './AgentSessionStarts';

const start = (delegationId: string) =>
	({ delegationId, autoApproved: false, projectId: 'p1' }) as AgentSessionStartEvent;

describe('addRequest', () => {
	it('keeps one request when the core announces a delegation again', () => {
		const once = addRequest([], start('d1'));
		expect(addRequest(once, start('d1'))).toEqual([start('d1')]);
		expect(addRequest(once, start('d2'))).toEqual([start('d1'), start('d2')]);
	});
});

describe('resolveRequest', () => {
	beforeEach(() => {
		h.toasts = [];
		h.errors = [];
	});

	it('says a request decided elsewhere was handled, not that it failed', async () => {
		h.resolve = () => Promise.reject({ kind: 'Conflict', message: 'no longer waiting' });
		await resolveRequest('d1', true);
		expect(h.toasts).toEqual(['This request was already handled']);
		expect(h.errors).toEqual([]);
	});

	it('reports any other failure as an error', async () => {
		h.resolve = () => Promise.reject({ kind: 'Process', message: 'the core closed' });
		await resolveRequest('d1', false);
		expect(h.toasts).toEqual([]);
		expect(h.errors).toEqual(['Could not resolve the delegation: Process: the core closed']);
	});
});
