import { formatError } from '@factorai/core-client';
import { Button } from '@factorai/ui';
import { useState } from 'react';
import { bridge, type Confirmation } from '../lib/bridge';

/** A button for a call that needs a signed confirmation (ADR-0148): it asks
 *  the host for its summary, shows it, and signs and runs it only on Confirm. */
export function Confirm({
	hostId,
	method,
	params,
	label,
	done,
	className,
}: {
	hostId: string;
	method: string;
	params: unknown;
	label: string;
	done: () => void;
	className?: string;
}) {
	const [asked, setAsked] = useState<Confirmation>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');

	const step = async (f: () => Promise<void>) => {
		setBusy(true);
		setError('');
		try {
			await f();
		} catch (e) {
			setError(formatError(e));
			setAsked(undefined);
		} finally {
			setBusy(false);
		}
	};

	return (
		<div className="flex flex-col gap-2">
			{asked ? (
				<>
					<p className="break-words text-sm" data-testid="confirm-summary">
						{asked.summary}
					</p>
					<Button
						variant="destructive"
						className="h-12"
						disabled={busy}
						autoFocus
						onClick={() =>
							void step(async () => {
								await asked.run();
								setAsked(undefined);
								done();
							})
						}
					>
						Confirm
					</Button>
					<Button variant="outline" className="h-12" onClick={() => setAsked(undefined)}>
						Cancel
					</Button>
				</>
			) : (
				<Button
					variant="outline"
					className={className ?? 'h-12'}
					disabled={busy}
					onClick={() =>
						void step(async () => setAsked(await bridge.confirm(hostId, method, params)))
					}
				>
					{label}
				</Button>
			)}
			{error && (
				<p className="text-sm text-destructive" role="alert">
					{error}
				</p>
			)}
		</div>
	);
}
