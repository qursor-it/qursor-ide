// Renames the renderer's persisted stores to their Locus keys (ADR-0156 §6).
// A key is copied only when the new one is absent, so a second run, or a store
// that already wrote under its new name, is never overwritten. The earlier keys
// stay where they are. Written in the erasable subset of TypeScript so that
// `node --test` can run it as it is.

/** Earlier key -> Locus key. `qursor.servers.launched` is sessionStorage and starts over. */
const RENAMES: Record<string, string> = {
	...Object.fromEntries(
		[
			'canvas',
			'gitmode',
			'panel',
			'prTabs',
			'prefs',
			'reviewDrafts',
			'shells',
			'sidebar',
			'tabLayout',
			'terminals',
			'viewer',
			'zoom',
		].map((name) => [`factorai.${name}`, `locus.${name}`]),
	),
	'qursor.servers': 'locus.servers',
	'qursor.phoneLedger': 'locus.phoneLedger',
};

export const MARKER_KEY = 'locus.storageRenamed';

/** Never throws: a blocked or full storage leaves the earlier keys, which is what the stores fall back on. */
export function renameStorage(storage: Storage): void {
	try {
		if (storage.getItem(MARKER_KEY) !== null) return;
	} catch {
		return;
	}
	for (const [from, to] of Object.entries(RENAMES)) {
		try {
			const value = storage.getItem(from);
			if (value !== null && storage.getItem(to) === null) storage.setItem(to, value);
		} catch {
			// This key only; the next load tries it again, as no marker is set below.
		}
	}
	try {
		storage.setItem(MARKER_KEY, '1');
	} catch {
		// Without the marker a later load repeats the copy, which never overwrites.
	}
}
