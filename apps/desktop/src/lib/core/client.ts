import type { CoreEndpoint } from '@factorai/types';
import { connectCore, type CoreClient } from '@factorai/core-client';
import { invoke } from '@tauri-apps/api/core';
import { isTauri } from '@lib/tauri';
import { mockCore } from './mock';
import { watchPhones } from './phoneWatch';

// The socket client itself is `@factorai/core-client`, shared with the Locus
// phone app (F52); this file keeps one per host.
export type { CoreClient, CoreStatus, Payload } from '@factorai/core-client';

const clients = new Map<string, CoreClient>();

/** One client per host: `local`, or a saved server's id whose core runs as a
 *  service (ADR-0131). The local core opens the SSH tunnel to a remote one and
 *  hands back its endpoint; every reconnect asks again, so a restarted remote
 *  core is found where it listens now. */
export function coreClient(hostId = 'local'): CoreClient {
	let client = clients.get(hostId);
	if (!client) {
		if (isTauri()) {
			client = connectCore(
				() =>
					hostId === 'local'
						? invoke<CoreEndpoint>('core_endpoint')
						: coreClient('local').request<CoreEndpoint>('host.connect', { serverId: hostId }),
				{ appVersion: __APP_VERSION__ },
			);
			// The core decides that a session wants you; only the app can show it (F32).
			client.on('attention', (notice) => {
				invoke('attention_show', { notice }).catch((e: unknown) =>
					console.error('attention_show failed', e),
				);
			});
		} else {
			client = mockCore(hostId);
		}
		// Only a server's core serves phones, never this computer's.
		if (hostId !== 'local') watchPhones(hostId, client);
		clients.set(hostId, client);
	}
	return client;
}

/** A host's client if one exists, without connecting: a status may be read
 *  without logging in to the server (F45 logs in only on the human's act). */
export function peekCoreClient(hostId: string): CoreClient | undefined {
	return clients.get(hostId);
}

/** Close a host's client and forget it: the next `coreClient(hostId)` connects
 *  afresh. For Reconnect after a failure, and for a deleted host (F51). */
export function dropCoreClient(hostId: string): void {
	if (hostId === 'local') return;
	clients.get(hostId)?.close();
	clients.delete(hostId);
}
