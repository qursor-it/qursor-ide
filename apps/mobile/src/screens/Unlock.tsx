import { formatError } from '@factorai/core-client';
import { Button } from '@factorai/ui';
import { useEffect, useRef, useState } from 'react';
import { bridge } from '../lib/bridge';
import { Page } from './Page';

/** The biometric check when Locus opens or comes back (ADR-0149): it asks at
 *  once, and Unlock asks again after a cancel or a failure. */
export function Unlock({ done }: { done: () => void }) {
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState('');
	const asked = useRef(false);
	const ask = async () => {
		setBusy(true);
		setError('');
		try {
			await bridge.unlock();
			done();
		} catch (e) {
			setError(formatError(e));
		} finally {
			setBusy(false);
		}
	};
	useEffect(() => {
		// Once, even under StrictMode's second mount: one system prompt.
		if (asked.current) return;
		asked.current = true;
		void ask();
	});
	return (
		<Page title="Locus">
			<p className="mb-4 text-sm text-muted-foreground">
				Locus is locked. Unlock it with your fingerprint or face.
			</p>
			<Button className="h-12 w-full" disabled={busy} onClick={() => void ask()}>
				Unlock
			</Button>
			{error && (
				<p className="mt-2 text-sm text-destructive" role="alert">
					{error}
				</p>
			)}
		</Page>
	);
}
