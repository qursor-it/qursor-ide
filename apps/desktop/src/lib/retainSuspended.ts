import { cmd } from '@lib/tauri';
import { useTerminalStore } from '@store/terminalStore';

/**
 * Tell the core to forget every suspended session without an open tab
 * (ADR-0129). Without it `suspended.json` keeps a closed tab's session for ever
 * and the tray counts it. Called once at boot, after the suspended set was read.
 */
export function retainSuspended(): void {
	const sessionIds = useTerminalStore.getState().tabs.map((t) => t.sessionId);
	cmd
		.terminalRetainSuspended(sessionIds)
		.catch((e) => console.error('terminal_retain_suspended failed', e));
}

/** `retainSuspended` each time a tab leaves the strip. Returns the unsubscribe. */
export function retainSuspendedOnTabClose(): () => void {
	return useTerminalStore.subscribe((s, prev) => {
		if (s.tabs === prev.tabs) return;
		const open = new Set(s.tabs.map((t) => t.sessionId));
		if (prev.tabs.some((t) => !open.has(t.sessionId))) retainSuspended();
	});
}
