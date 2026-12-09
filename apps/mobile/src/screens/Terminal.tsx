import { formatError } from '@factorai/core-client';
import type { TerminalStatusDto } from '@factorai/types';
import { Terminal as Xterm } from '@xterm/xterm';
import { useEffect, useRef } from 'react';
import { bridge, type PairedHost } from '../lib/bridge';
import { Page } from './Page';

/** What the terminal shows, read only: typing needs the input lease (F52),
 *  which a later slice adds. */
export function Terminal({
	host,
	terminal,
	back,
}: {
	host: PairedHost;
	terminal: TerminalStatusDto;
	back: () => void;
}) {
	const box = useRef<HTMLDivElement>(null);
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const term = new Xterm({ disableStdin: true, fontSize: 12, convertEol: false });
		term.open(el);
		let detach: (() => void) | undefined;
		let gone = false;
		void bridge
			.client(host.hostId)
			.attach(terminal.id, (bytes) => gone || term.write(bytes), { snapshot: true })
			.then((a) => (gone ? a.detach() : (detach = a.detach)))
			.catch((e: unknown) => gone || term.write(`\r\n[could not attach: ${formatError(e)}]`));
		return () => {
			gone = true;
			detach?.();
			term.dispose();
		};
	}, [host.hostId, terminal.id]);
	return (
		<Page title={terminal.agent ?? 'Shell'} back={back}>
			<div ref={box} className="h-full" data-testid="terminal" />
		</Page>
	);
}
