import { useSyncExternalStore } from 'react';
import { type CoreStatus, coreClient, peekCoreClient } from '@lib/core/client';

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

const noWatch = () => () => undefined;
const noStatus = () => undefined;

/** A server core's status (F51), or `undefined` while nothing has connected to
 *  it: unlike `useCoreStatus`, it never opens the connection itself. A caller
 *  re-renders when a tab attaches, which is when a client comes to exist. */
export function useHostStatus(hostId: string): CoreStatus | undefined {
	const client = peekCoreClient(hostId);
	return useSyncExternalStore(client?.onStatus ?? noWatch, client?.status ?? noStatus);
}
