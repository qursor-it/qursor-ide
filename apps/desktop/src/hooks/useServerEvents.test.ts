import type { ConfirmEvent } from '@factorai/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
	confirm: null as null | ((c: unknown) => void),
	connected: null as null | (() => void),
	toasts: 0,
}));

// The effect runs once, immediately: enough without a DOM.
vi.mock('react', () => ({ useEffect: (fn: () => unknown) => void fn() }));
vi.mock('@factorai/ui', () => ({ toast: () => void h.toasts++ }));
vi.mock('@lib/tauri', () => ({
	events: {
		onAgentTerminalRun: () => Promise.resolve(() => {}),
		onAgentTerminalConfirm: (cb: (c: unknown) => void) => {
			h.confirm = cb;
			return Promise.resolve(() => {});
		},
		onCoreConnected: (cb: () => void) => {
			h.connected = cb;
			return Promise.resolve(() => {});
		},
	},
	cmd: {},
}));

import { useServerStore } from '@store/serverStore';
import { useServerEvents } from './useServerEvents';

const confirm = { id: 'c1', terminalId: 't1', serverName: 'web' } as ConfirmEvent;

describe('useServerEvents', () => {
	beforeEach(() => {
		useServerStore.setState({ confirms: [] });
		h.toasts = 0;
	});

	it('keeps one card when the core announces a confirmation again', () => {
		useServerEvents();
		h.confirm?.(confirm);
		h.confirm?.(confirm);
		expect(useServerStore.getState().confirms).toEqual([confirm]);
		expect(h.toasts).toBe(1);
	});

	it('drops on a reconnect the cards the core does not announce again', () => {
		const other = { ...confirm, id: 'c2' };
		useServerEvents();
		h.confirm?.(confirm);
		h.confirm?.(other);
		// `c1` ended while the socket was down; `c2` still waits.
		h.connected?.();
		expect(useServerStore.getState().confirms).toEqual([]);
		h.confirm?.(other);
		expect(useServerStore.getState().confirms).toEqual([other]);
		// Back, not new: no second toast.
		expect(h.toasts).toBe(2);
	});
});
