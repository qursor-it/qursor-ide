import { useSyncExternalStore } from 'react';
import type { ThemeMedia } from '@lib/theme';

/**
 * Whether the app moves (ADR-0160, specs/09-branding.md B6).
 *
 * Shaped like `lib/theme.ts`: the preference resolves against the OS
 * `prefers-reduced-motion` setting and lands as `data-motion` on `<html>`. The
 * stylesheet reads that attribute, so everything CSS draws obeys it. SMIL
 * ignores CSS, which is why the animated mark asks `useMotion()` instead.
 */

/** What the human chose in Settings → Appearance. */
export type MotionPref = 'system' | 'on' | 'off';
/** What is in effect: `system` resolved against the OS. */
export type Motion = 'full' | 'reduced';

export const MOTION_PREFS: readonly { id: MotionPref; label: string }[] = [
	{ id: 'system', label: 'System' },
	{ id: 'on', label: 'On' },
	{ id: 'off', label: 'Off' },
];

/** A stored or selected value narrowed to a preference; anything unknown is `system`. */
export function motionPrefOf(value: unknown): MotionPref {
	return value === 'on' || value === 'off' ? value : 'system';
}

export function resolveMotion(pref: MotionPref, osReduce: boolean): Motion {
	if (pref === 'on') return 'full';
	if (pref === 'off') return 'reduced';
	return osReduce ? 'reduced' : 'full';
}

interface MotionDeps {
	getPref: () => MotionPref;
	/** Called on every preference write; the handler re-reads `getPref`. */
	subscribePref: (listener: () => void) => () => void;
	/** `prefers-reduced-motion: reduce`. */
	media: ThemeMedia;
	root: { setAttribute(name: string, value: string): void };
}

// Module state, for the same reason as the theme's: imports run before main.tsx.
const listeners = new Set<() => void>();
let motion: Motion = 'full';

/** The motion setting in effect now. */
export function currentMotion(): Motion {
	return motion;
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** Re-renders on a change of the resolved motion, for what CSS cannot reach. */
export function useMotion(): Motion {
	return useSyncExternalStore(subscribe, currentMotion);
}

/** Apply the setting and keep it applied; called from `main.tsx` before the first render. */
export function installMotion(deps: MotionDeps): void {
	const update = () => {
		const next = resolveMotion(deps.getPref(), deps.media.matches);
		const changed = next !== motion;
		motion = next;
		deps.root.setAttribute('data-motion', motion);
		if (changed) for (const listener of listeners) listener();
	};
	update();
	// App-lifetime, like the theme's: neither is ever removed.
	deps.media.addEventListener('change', update);
	deps.subscribePref(update);
}
