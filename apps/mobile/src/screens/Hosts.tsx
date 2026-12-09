import { formatError } from '@factorai/core-client';
import { Button } from '@factorai/ui';
import { useEffect, useState } from 'react';
import type { Go } from '../App';
import { bridge, type PairedHost } from '../lib/bridge';
import { Page, ROW } from './Page';

export function Hosts({ go }: { go: Go }) {
	const [hosts, setHosts] = useState<PairedHost[]>();
	const [error, setError] = useState('');
	useEffect(() => {
		bridge.hosts().then(setHosts, (e: unknown) => setError(formatError(e)));
	}, []);
	if (!hosts) {
		return (
			<Page title="Locus">
				{error && (
					<p className="text-sm text-destructive" role="alert">
						{error}
					</p>
				)}
			</Page>
		);
	}
	return (
		<Page title="Locus">
			{hosts.length === 0 && (
				<p className="mb-4 text-sm text-muted-foreground">
					No host yet. On the desktop, open a server's menu and choose Pair a phone.
				</p>
			)}
			<ul className="mb-4 flex flex-col gap-2">
				{hosts.map((h) => (
					<li key={h.hostId}>
						<Button variant="outline" className={ROW} onClick={() => go({ name: 'host', host: h })}>
							<span className="flex min-w-0 flex-col">
								<span className="truncate">{h.hostName}</span>
								<span className="text-xs opacity-70">
									{h.pairAgain ? 'Pair again' : h.role === 'owner' ? 'Owner' : 'Teammate'}
								</span>
							</span>
						</Button>
					</li>
				))}
			</ul>
			<Button className="h-12 w-full" onClick={() => go({ name: 'pair' })}>
				Pair a host
			</Button>
		</Page>
	);
}
