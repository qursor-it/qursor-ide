import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@lib/tauri', () => ({
	cmd: { terminalRetainSuspended: vi.fn(() => Promise.resolve()) },
}));

import { cmd } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';
import { retainSuspended, retainSuspendedOnTabClose } from './retainSuspended';

const tab = (sessionId: string) => ({ sessionId, projectId: 'p1' });

describe('retainSuspended', () => {
	beforeEach(() => useTerminalStore.setState({ bySession: {}, tabs: [tab('a'), tab('b')] }));

	it('sends the open tabs', () => {
		retainSuspended();
		expect(cmd.terminalRetainSuspended).toHaveBeenCalledWith(['a', 'b']);
	});

	it('sends what is left when a tab closes, and nothing when one opens', () => {
		const stop = retainSuspendedOnTabClose();
		useTerminalStore.getState().openTab('c', 'p1');
		expect(cmd.terminalRetainSuspended).not.toHaveBeenCalled();
		useTerminalStore.getState().detach('a');
		expect(cmd.terminalRetainSuspended).toHaveBeenCalledWith(['b', 'c']);
		stop();
	});
});
