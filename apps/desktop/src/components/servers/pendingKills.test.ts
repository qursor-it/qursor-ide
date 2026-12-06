import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CoreClient } from '@lib/core/client';
import { useServerStore } from '@store/serverStore';
import { flushPendingKills } from './pendingKills';

/** The tests run in node, so the store's storages are two-method stand-ins,
 *  in place before it is created. */
const saved = vi.hoisted(() => {
	const data = new Map<string, string>();
	const storage = {
		getItem: (k: string) => data.get(k) ?? null,
		setItem: (k: string, v: string) => void data.set(k, v),
		removeItem: (k: string) => void data.delete(k),
	};
	globalThis.localStorage = storage as unknown as Storage;
	globalThis.sessionStorage = storage as unknown as Storage;
	return data;
});

/** A host whose `terminal.kill` fails for the ids in `refuse`. */
function host(refuse: string[] = []) {
	const request = vi.fn(async (_method: string, params?: unknown) => {
		const { id } = params as { id: string };
		if (refuse.includes(id)) throw { kind: 'Process', message: 'no' };
	});
	return { request: request as unknown as CoreClient['request'], calls: request.mock.calls };
}

describe('pending kills (F51)', () => {
	beforeEach(() => useServerStore.setState({ pendingKills: [] }));

	it('kills only the matching shells of that server and forgets what is done', async () => {
		const s = useServerStore.getState();
		s.addPendingKill('s1', 'ssh:a');
		s.addPendingKill('s1', 'ssh:gone');
		s.addPendingKill('s2', 'ssh:b');
		const h = host();
		await flushPendingKills({ request: h.request } as CoreClient, 's1', [
			{ id: 't1', clientKey: 'ssh:a' },
			{ id: 't2', clientKey: 'ssh:b' },
			{ id: 't3', clientKey: null },
		]);
		expect(h.calls).toEqual([['terminal.kill', { id: 't1' }]]);
		expect(useServerStore.getState().pendingKills).toEqual([{ serverId: 's2', key: 'ssh:b' }]);
	});

	it('keeps a kill that fails for the next connection', async () => {
		useServerStore.getState().addPendingKill('s1', 'ssh:a');
		const h = host(['t1']);
		await flushPendingKills({ request: h.request } as CoreClient, 's1', [
			{ id: 't1', clientKey: 'ssh:a' },
		]);
		expect(useServerStore.getState().pendingKills).toEqual([{ serverId: 's1', key: 'ssh:a' }]);
	});

	it('clearing a server with no keys forgets all of its own', () => {
		const s = useServerStore.getState();
		s.addPendingKill('s1', 'ssh:a');
		s.addPendingKill('s2', 'ssh:b');
		s.clearPendingKills('s1');
		expect(useServerStore.getState().pendingKills).toEqual([{ serverId: 's2', key: 'ssh:b' }]);
	});

	it('is persisted, unlike a tab terminal', () => {
		useServerStore.getState().addPendingKill('s1', 'ssh:a');
		const state = JSON.parse(saved.get('qursor.servers') ?? '{}').state;
		expect(state.pendingKills).toEqual([{ serverId: 's1', key: 'ssh:a' }]);
	});
});
