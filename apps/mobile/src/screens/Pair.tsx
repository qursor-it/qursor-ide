import { formatError } from '@factorai/core-client';
import { Button, Input, Label } from '@factorai/ui';
import { useEffect, useRef, useState } from 'react';
import { bridge, type PairedHost } from '../lib/bridge';
import { Page } from './Page';

/** Paste the link the desk shows under its code (F52); the desk then asks to
 *  Allow, showing this phone's key, which is shown here too to compare. */
export function Pair({ back, done }: { back: () => void; done: (host: PairedHost) => void }) {
	const [link, setLink] = useState('');
	const [name, setName] = useState('Android phone');
	const [fingerprint, setFingerprint] = useState('');
	const [waiting, setWaiting] = useState(false);
	const [error, setError] = useState('');
	// A pairing resolves when the desk decides, maybe after the human left.
	const left = useRef(false);
	useEffect(() => {
		left.current = false;
		void bridge.fingerprint().then(setFingerprint);
		return () => {
			left.current = true;
		};
	}, []);

	const pair = async () => {
		setError('');
		setWaiting(true);
		try {
			const host = await bridge.pair(link.trim(), name.trim());
			if (!left.current) done(host);
		} catch (e) {
			setError(formatError(e));
			setWaiting(false);
		}
	};

	return (
		<Page title="Pair a host" back={back}>
			<form
				className="flex flex-col gap-4"
				onSubmit={(e) => {
					e.preventDefault();
					void pair();
				}}
			>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="link">Pairing link</Label>
					<Input
						id="link"
						className="h-12"
						placeholder="locus://pair?code=…"
						autoCapitalize="off"
						autoCorrect="off"
						value={link}
						disabled={waiting}
						onChange={(e) => setLink(e.target.value)}
					/>
				</div>
				<div className="flex flex-col gap-1.5">
					<Label htmlFor="name">This phone's name</Label>
					<Input
						id="name"
						className="h-12"
						maxLength={64}
						value={name}
						disabled={waiting}
						onChange={(e) => setName(e.target.value)}
					/>
				</div>
				<div className="flex flex-col gap-1">
					<span className="text-xs text-muted-foreground">This phone's key</span>
					<code className="break-all font-mono text-xs" data-testid="fingerprint">
						{fingerprint}
					</code>
				</div>
				{waiting && (
					<p className="text-sm" role="status">
						Waiting for the desk. Allow only if it shows the same key.
					</p>
				)}
				{error && (
					<p className="text-sm text-destructive" role="alert">
						{error}
					</p>
				)}
				<Button type="submit" className="h-12" disabled={waiting || !link.trim() || !name.trim()}>
					Pair
				</Button>
			</form>
		</Page>
	);
}
