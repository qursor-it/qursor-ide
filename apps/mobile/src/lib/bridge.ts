import type { CoreClient } from '@factorai/core-client';
import type { PhoneLease, PhoneScope } from '@factorai/types';
import { mockBridge } from './mock';
import { tauriBridge } from './tauri';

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

/** A call the host summarised, waiting for the human's yes. */
export interface Confirmation {
	summary: string;
	run(): Promise<unknown>;
}

/** What the screens need from the phone's side: Rust in the app, a mock in a
 *  browser. */
export interface Bridge {
	/** The biometric check when Locus opens (ADR-0149); it loads the keys. */
	unlock(): Promise<void>;
	/** Locks the keys until the next `unlock`. */
	lock(): Promise<void>;
	/** The keys locked again (the connection key's hour ended). */
	onLocked(cb: () => void): () => void;
	hosts(): Promise<PairedHost[]>;
	/** This phone's key, as the desk shows it at Allow. */
	fingerprint(): Promise<string>;
	/** Redeems a `locus://pair?code=` link; resolves once the desk allowed it. */
	pair(link: string, deviceName: string): Promise<PairedHost>;
	/** Gives up a pairing that waits for the desk; its code is spent. */
	cancelPair(): void;
	/** Scans the desk's QR code for its link; absent where there is no camera. */
	scan?: () => Promise<string>;
	/** Each `locus://pair` link the system opens the app with, the one it was
	 *  started with first. */
	links(cb: (link: string) => void): () => void;
	/** Opens the input lease on the host's current session (ADR-0145): the
	 *  host's challenge, signed by this phone's per-use key. */
	lease(hostId: string): Promise<PhoneLease>;
	/** Asks the host to summarise a call that needs a signed confirmation
	 *  (ADR-0148); `run` signs exactly that summary with the per-use key and
	 *  runs the call. */
	confirm(hostId: string, method: string, params: unknown): Promise<Confirmation>;
	/** One session per host, kept while the app runs. */
	client(hostId: string): CoreClient;
	/** Forgets the host here, after `device.revokeSelf` there. */
	forget(hostId: string): Promise<void>;
}

/** Rust in the app; the mock only in a browser, so no build can reach it. */
export const bridge: Bridge = '__TAURI_INTERNALS__' in window ? tauriBridge() : mockBridge();
