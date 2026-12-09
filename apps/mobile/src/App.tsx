import type { TerminalStatusDto } from '@factorai/types';
import { useEffect, useState } from 'react';
import type { PairedHost } from './lib/bridge';
import { Device } from './screens/Device';
import { Host } from './screens/Host';
import { Hosts } from './screens/Hosts';
import { Pair } from './screens/Pair';
import { Terminal } from './screens/Terminal';

type Screen =
	| { name: 'hosts' }
	| { name: 'pair' }
	| { name: 'host'; host: PairedHost }
	| { name: 'terminal'; host: PairedHost; terminal: TerminalStatusDto }
	| { name: 'device'; host: PairedHost };

export type Go = (next: Screen) => void;

/** How many screens sit above Hosts, as the history entry records it. */
const depthOf = (state: unknown) => (state as { depth?: number } | null)?.depth ?? 0;

/** A stack of screens on the browser history, one entry each, so Android's back
 *  gesture pops one rather than closing the app. */
export function App() {
	const [stack, setStack] = useState<Screen[]>([{ name: 'hosts' }]);
	useEffect(() => {
		const moved = (e: PopStateEvent) => setStack((s) => s.slice(0, depthOf(e.state) + 1));
		window.addEventListener('popstate', moved);
		return () => window.removeEventListener('popstate', moved);
	}, []);
	const go: Go = (next) => {
		history.pushState({ depth: stack.length }, '');
		setStack([...stack, next]);
	};
	/** Back to the list, e.g. after an unpair, popping the history with it. */
	const home = () => history.go(-depthOf(history.state));
	const back = () => history.back();

	const screen = stack[stack.length - 1];
	switch (screen.name) {
		case 'hosts':
			return <Hosts go={go} />;
		case 'pair':
			return (
				<Pair back={back} done={(host) => setStack([{ name: 'hosts' }, { name: 'host', host }])} />
			);
		case 'host':
			return <Host host={screen.host} go={go} back={back} />;
		case 'terminal':
			return <Terminal host={screen.host} terminal={screen.terminal} back={back} />;
		case 'device':
			return <Device host={screen.host} back={back} unpaired={home} />;
	}
}
