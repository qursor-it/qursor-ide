import { useSyncExternalStore } from 'react';
import { type CoreStatus, coreClient } from '@lib/core/client';

/**
 * Whether the renderer is connected to qursor-core (specs/05-features.md F29).
 *
 * The client hands back the same object until something changes, which is what
 * `useSyncExternalStore` needs from a snapshot.
 */
export function useCoreStatus(): CoreStatus {
	const client = coreClient();
	return useSyncExternalStore(client.onStatus, client.status);
}
