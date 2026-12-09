import { formatError } from '@factorai/core-client';
import { Button, Input, Label } from '@factorai/ui';
import { useEffect, useRef, useState } from 'react';
import { bridge, type PairedHost } from '../lib/bridge';
import { Page } from './Page';

/** Paste the link the desk shows under its code (F52); the desk then asks to
 *  Allow, showing this phone's key, which is shown here too to compare. */
export function Pair({
	link: opened = '',
	back,
	done,
}: {
	link?: string;
	back: () => void;
	done: (host: PairedHost) => void;
}) {
	const [link, setLink] = useState(opened);
	const [name, setName] = useState('Android phone');
	const [fingerprint, setFingerprint] = useState('');
	const [waiting, setWaiting] = useState(false);
	const [error, setError] = useState('');
	// A pairing resolves when the desk decides, maybe after the human left.
	const left = useRef(false);
	const pending = useRef(false);
	useEffect(() => {
		left.current = false;
		bridge.fingerprint().then(setFingerprint, (e: unknown) => setError(formatError(e)));
		return () => {
			left.current = true;
			// Leaving gives the code up rather than pairing behind the human's back.
			if (pending.current) bridge.cancelPair();
		};
	}, []);

	const pair = async () => {
		setError('');
		setWaiting(true);
		pending.current = true;
		try {
			const host = await bridge.pair(link.trim(), name.trim());
			if (!left.current) done(host);
		} catch (e) {
			if (!left.current) setError(formatError(e));
			setWaiting(false);
		} finally {
			pending.current = false;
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
				{bridge.scan && (
					<Button
						type="button"
						variant="outline"
						className="h-12"
						disabled={waiting}
						onClick={() => {
							setError('');
							bridge.scan?.().then(setLink, (e: unknown) => setError(formatError(e)));
						}}
					>
						Scan the desk's code
					</Button>
				)}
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
