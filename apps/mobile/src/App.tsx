import type { TerminalStatusDto } from '@factorai/types';
import { useEffect, useRef, useState } from 'react';
import { bridge, type PairedHost } from './lib/bridge';
import { Device } from './screens/Device';
import { Host } from './screens/Host';
import { Hosts } from './screens/Hosts';
import { Pair } from './screens/Pair';
import { Terminal } from './screens/Terminal';
import { Unlock } from './screens/Unlock';

type Screen =
	| { name: 'hosts' }
	| { name: 'pair'; link?: string }
	| { name: 'host'; host: PairedHost }
	| { name: 'terminal'; host: PairedHost; terminal: TerminalStatusDto }
	| { name: 'device'; host: PairedHost };

export type Go = (next: Screen) => void;

/** Hidden longer than this, Locus asks for the biometric again (ADR-0149). */
const RELOCK_MS = 5 * 60_000;

/** How many screens sit above Hosts, as the history entry records it. */
const depthOf = (state: unknown) => (state as { depth?: number } | null)?.depth ?? 0;

/** A stack of screens on the browser history, one entry each, so Android's back
 *  gesture pops one rather than closing the app. */
export function App() {
	const [stack, setStack] = useState<Screen[]>([{ name: 'hosts' }]);
	const [unlocked, setUnlocked] = useState(false);
	useEffect(() => {
		let hiddenAt = 0;
		const seen = () => {
			if (document.hidden) hiddenAt = Date.now();
			else if (hiddenAt && Date.now() - hiddenAt > RELOCK_MS) {
				setUnlocked(false);
				void bridge.lock();
			}
		};
		document.addEventListener('visibilitychange', seen);
		const unlisten = bridge.onLocked(() => setUnlocked(false));
		return () => {
			document.removeEventListener('visibilitychange', seen);
			unlisten();
		};
	}, []);
	// A link waiting for the history to unwind to Hosts before Pair opens on it.
	const pending = useRef<string | null>(null);
	// A pairing link the system opened the app with goes to Pair, filled in, one
	// back gesture above Hosts whatever screen was showing.
	useEffect(() => {
		const open = (link: string) => {
			history.pushState({ depth: 1 }, '');
			setStack([{ name: 'hosts' }, { name: 'pair', link }]);
		};
		const unlisten = bridge.links((link) => {
			if (!link.startsWith('locus://pair')) return;
			const depth = depthOf(history.state);
			if (depth === 0) return open(link);
			pending.current = link;
			history.go(-depth);
		});
		const moved = (e: PopStateEvent) => {
			setStack((s) => s.slice(0, depthOf(e.state) + 1));
			const link = pending.current;
			if (link === null || depthOf(e.state) !== 0) return;
			pending.current = null;
			open(link);
		};
		window.addEventListener('popstate', moved);
		return () => {
			unlisten();
			window.removeEventListener('popstate', moved);
		};
	}, []);
	const go: Go = (next) => {
		history.pushState({ depth: stack.length }, '');
		setStack([...stack, next]);
	};
	/** Back to the list, e.g. after an unpair, popping the history with it. */
	const home = () => history.go(-depthOf(history.state));
	const back = () => history.back();

	// The stack is kept under the lock; its screens mount again after it.
	if (!unlocked) return <Unlock done={() => setUnlocked(true)} />;
	const screen = stack[stack.length - 1];
	switch (screen.name) {
		case 'hosts':
			return <Hosts go={go} />;
		case 'pair':
			return (
				<Pair
					key={screen.link}
					link={screen.link}
					back={back}
					done={(host) => setStack([{ name: 'hosts' }, { name: 'host', host }])}
				/>
			);
		case 'host':
			return <Host host={screen.host} go={go} back={back} />;
		case 'terminal':
			return <Terminal host={screen.host} terminal={screen.terminal} back={back} />;
		case 'device':
			return <Device host={screen.host} back={back} unpaired={home} />;
	}
}
