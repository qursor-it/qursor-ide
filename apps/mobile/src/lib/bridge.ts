import type { CoreClient } from '@factorai/core-client';
import type { PhoneScope } from '@factorai/types';
import { mockBridge } from './mock';

/** A host this phone is paired to, as the phone keeps it (F52). */
export interface PairedHost {
	hostId: string;
	hostName: string;
	deviceId: string;
	deviceName: string;
	role: 'owner' | 'teammate';
	scopes: PhoneScope[];
	/** The host refused this phone's key (4003): pair it again. */
	pairAgain: boolean;
}

/** What the screens need from the phone's side: Rust in the app, a mock in a
 *  browser. */
export interface Bridge {
	hosts(): Promise<PairedHost[]>;
	/** This phone's key, as the desk shows it at Allow. */
	fingerprint(): Promise<string>;
	/** Redeems a `locus://pair?code=` link; resolves once the desk allowed it. */
	pair(link: string, deviceName: string): Promise<PairedHost>;
	/** One session per host, kept while the app runs. */
	client(hostId: string): CoreClient;
	/** Forgets the host here, after `device.revokeSelf` there. */
	forget(hostId: string): Promise<void>;
}

// shortcut: the Rust bridge lands in the next slice; until then the app has the
// mock only, which pairs nothing without a fixture.
export const bridge: Bridge = mockBridge();
