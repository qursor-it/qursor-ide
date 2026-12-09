import type { TerminalStatusDto } from '@factorai/types';
import { useEffect, useState } from 'react';
import type { PairedHost } from './lib/bridge';
import { Device } from './screens/Device';
import { Host } from './screens/Host';
import { Hosts } from './screens/Hosts';
import { Pair } from './screens/Pair';
import { Terminal } from './screens/Terminal';

export type Screen =
	| { name: 'hosts' }
	| { name: 'pair' }
	| { name: 'host'; host: PairedHost }
	| { name: 'terminal'; host: PairedHost; terminal: TerminalStatusDto }
	| { name: 'device'; host: PairedHost };

export type Go = (next: Screen) => void;

/** A stack of screens on the browser history, so Android's back gesture pops
 *  one rather than closing the app. */
export function App() {
	const [stack, setStack] = useState<Screen[]>([{ name: 'hosts' }]);
	useEffect(() => {
		const back = () => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s));
		window.addEventListener('popstate', back);
		return () => window.removeEventListener('popstate', back);
	}, []);
	const go: Go = (next) => {
		history.pushState(null, '');
		setStack((s) => [...s, next]);
	};
	/** Back to the list, e.g. after an unpair: the history keeps its length, and
	 *  a back from there stays on the list. */
	const home = () => setStack([{ name: 'hosts' }]);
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
