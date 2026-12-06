import type { CoreClient } from '@lib/core/client';
import { useServerStore } from '@store/serverStore';

export type RunningShell = { id: string; clientKey?: string | null };

/**
 * End the shells of core tabs closed while `serverId` was not connected (F51),
 * on a connection the human made. A key with no running shell is forgotten (it
 * exited, or the core was reinstalled); one whose kill fails is tried again on
 * the next connection.
 */
export async function flushPendingKills(
	host: CoreClient,
	serverId: string,
	running: readonly RunningShell[],
): Promise<void> {
	const pending = useServerStore.getState().pendingKills.filter((p) => p.serverId === serverId);
	const done: string[] = [];
	await Promise.all(
		pending.map(async ({ key }) => {
			const shell = running.find((t) => t.clientKey === key);
			try {
				if (shell) await host.request('terminal.kill', { id: shell.id });
				done.push(key);
			} catch {
				// Kept for the next connection.
			}
		}),
	);
	if (done.length) useServerStore.getState().clearPendingKills(serverId, done);
}
