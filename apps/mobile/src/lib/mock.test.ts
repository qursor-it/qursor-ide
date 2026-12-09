import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockBridge } from './mock';

const HOST = {
	hostId: 'h1',
	hostName: 'box',
	deviceId: 'd1',
	deviceName: 'Pixel',
	role: 'owner' as const,
	scopes: [],
	pairAgain: false,
};

describe('the mock bridge', () => {
	beforeEach(() => vi.stubGlobal('window', {}));
	afterEach(() => vi.unstubAllGlobals());

	it('pairs only a locus link, and only with a host to pair', async () => {
		const bridge = mockBridge();
		await expect(bridge.pair('https://x', 'p')).rejects.toThrow('Not a pairing link');
		await expect(bridge.pair('locus://pair?code=a', 'p')).rejects.toThrow('cannot pair yet');
		window.__LOCUS_MOCK__ = { pairs: HOST };
		await expect(bridge.pair('locus://pair?code=a', 'p')).resolves.toEqual(HOST);
		expect(await bridge.hosts()).toEqual([HOST]);
	});

	it('forgets a host, and pairing it again brings it back', async () => {
		window.__LOCUS_MOCK__ = { hosts: [HOST], pairs: HOST };
		const bridge = mockBridge();
		await bridge.forget('h1');
		expect(await bridge.hosts()).toEqual([]);
		await bridge.pair('locus://pair?code=a', 'p');
		expect(await bridge.hosts()).toEqual([HOST]);
	});

	it('answers a call from the fixture and refuses any other as not found', async () => {
		window.__LOCUS_MOCK__ = { calls: { h1: { 'terminal.list': [] } } };
		const client = mockBridge().client('h1');
		await expect(client.request('terminal.list')).resolves.toEqual([]);
		await expect(client.request('vault.list')).rejects.toMatchObject({ kind: 'NotFound' });
	});

	it('records requests and runs a confirmation only once the summary is known', async () => {
		window.__LOCUS_MOCK__ = { calls: { h1: { 'confirm.prepare': { summary: 'Kill it' } } } };
		const bridge = mockBridge();
		await expect(bridge.client('h1').request('confirm.prepare', { a: 1 })).resolves.toBeTruthy();
		expect(window.__LOCUS_MOCK__.requested).toEqual([
			{ method: 'confirm.prepare', params: { a: 1 } },
		]);
		const c = await bridge.confirm('h1', 'terminal.kill', { id: 't' });
		expect(c.summary).toBe('Kill it');
		expect(window.__LOCUS_MOCK__.confirmed).toBeUndefined();
		await c.run();
		expect(window.__LOCUS_MOCK__.confirmed).toEqual([
			{ method: 'terminal.kill', params: { id: 't' } },
		]);
		await expect(bridge.confirm('h2', 'terminal.kill', {})).rejects.toMatchObject({
			kind: 'NotFound',
		});
	});
});
