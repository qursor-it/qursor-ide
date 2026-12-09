import { describe, expect, it, vi } from 'vitest';

const calls: Array<{ cmd: string; args: Record<string, unknown> }> = [];
let channel: { onmessage: (data: ArrayBuffer) => void } | undefined;

vi.mock('@tauri-apps/api/core', () => ({
	Channel: function Channel() {
		channel = { onmessage: () => undefined };
		return channel;
	},
	invoke: async (cmd: string, args: Record<string, unknown>) => {
		calls.push({ cmd, args });
		return cmd === 'locus_open' ? 7 : undefined;
	},
}));

const { phoneSocket } = await import('./tauri');

const raw = (...bytes: number[]) => new Uint8Array(bytes).buffer;
const text = (s: string) => new Uint8Array([0, ...new TextEncoder().encode(s)]).buffer;

describe('the phone socket', () => {
	it('opens on the first message, splits JSON from frames, and closes on an empty one', async () => {
		const events: string[] = [];
		phoneSocket(
			{ url: 'locus:h', secret: '', hostId: 'h' },
			{
				open: () => events.push('open'),
				message: (d) =>
					events.push(typeof d === 'string' ? `json ${d}` : `frame ${new Uint8Array(d)}`),
				closed: () => events.push('closed'),
				error: () => events.push('error'),
			},
		);
		expect(calls.at(-1)).toMatchObject({ cmd: 'locus_open', args: { hostId: 'h' } });
		channel?.onmessage(text('{"type":"ready"}'));
		channel?.onmessage(raw(1, 0, 1, 104));
		channel?.onmessage(raw());
		expect(events).toEqual(['open', 'json {"type":"ready"}', 'frame 1,0,1,104', 'closed']);
	});

	it('sends JSON behind its type byte and frames as they are, in order', async () => {
		calls.length = 0;
		const socket = phoneSocket(
			{ url: 'locus:h', secret: '', hostId: 'h' },
			{ open() {}, message() {}, closed() {}, error() {} },
		);
		socket.send('{}');
		socket.send(new Uint8Array([2, 0, 1, 97]));
		socket.close();
		await vi.waitFor(() => expect(calls.length).toBe(4));
		expect(calls.map((c) => c.cmd)).toEqual([
			'locus_open',
			'locus_send',
			'locus_send',
			'locus_close',
		]);
		expect(calls[1].args).toEqual({ conn: 7, data: [0, 123, 125] });
		expect(calls[2].args).toEqual({ conn: 7, data: [2, 0, 1, 97] });
	});
});
