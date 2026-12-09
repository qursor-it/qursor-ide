import { formatError } from '@factorai/core-client';
import type { TerminalStatusDto } from '@factorai/types';
import { Button, IconButton } from '@factorai/ui';
import { Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { Go } from '../App';
import { bridge, type PairedHost } from '../lib/bridge';
import { Page, ROW } from './Page';

/** The last folder of a path: what a terminal row is named by. */
const folder = (cwd: string) => cwd.split(/[\\/]/).filter(Boolean).pop() ?? cwd;

export function Host({ host, go, back }: { host: PairedHost; go: Go; back: () => void }) {
	const [terminals, setTerminals] = useState<TerminalStatusDto[]>();
	const [error, setError] = useState('');
	useEffect(() => {
		bridge
			.client(host.hostId)
			.request<TerminalStatusDto[]>('terminal.list')
			.then(setTerminals, (e: unknown) => setError(formatError(e)));
	}, [host.hostId]);

	return (
		<Page
			title={host.hostName}
			back={back}
			action={
				<IconButton
					size="md"
					className="size-12"
					aria-label="This phone"
					onClick={() => go({ name: 'device', host })}
				>
					<Smartphone />
				</IconButton>
			}
		>
			<h2 className="mb-2 text-xs font-medium uppercase text-muted-foreground">Terminals</h2>
			{error && (
				<p className="text-sm text-destructive" role="alert">
					{error}
				</p>
			)}
			{terminals?.length === 0 && <p className="text-sm text-muted-foreground">Nothing running.</p>}
			<ul className="flex flex-col gap-2">
				{terminals?.map((t) => (
					<li key={t.id}>
						<Button
							variant="outline"
							className={ROW}
							onClick={() => go({ name: 'terminal', host, terminal: t })}
						>
							<span className="flex min-w-0 flex-col">
								<span className="truncate">
									{t.agent ?? 'Shell'} · {folder(t.cwd)}
								</span>
								<span className="text-xs opacity-70">{t.status}</span>
							</span>
						</Button>
					</li>
				))}
			</ul>
		</Page>
	);
}
