import { formatError } from '@factorai/core-client';
import type { PhoneDevice } from '@factorai/types';
import { Button } from '@factorai/ui';
import { useEffect, useState } from 'react';
import { bridge, type PairedHost } from '../lib/bridge';
import { Page } from './Page';

/** This phone as the host knows it, and the way to unpair from here (F52). */
export function Device({
	host,
	back,
	unpaired,
}: {
	host: PairedHost;
	back: () => void;
	unpaired: () => void;
}) {
	const [device, setDevice] = useState<PhoneDevice>();
	const [confirming, setConfirming] = useState(false);
	const [busy, setBusy] = useState(false);
	/** The host could not be told: forgetting it here is all that is left. */
	const [stranded, setStranded] = useState(host.pairAgain);
	const [error, setError] = useState('');
	useEffect(() => {
		bridge
			.client(host.hostId)
			.request<PhoneDevice>('device.self')
			.then(setDevice, (e: unknown) => setError(formatError(e)));
	}, [host.hostId]);

	const unpair = async () => {
		setBusy(true);
		setError('');
		try {
			if (!stranded) await bridge.client(host.hostId).request('device.revokeSelf');
			await bridge.forget(host.hostId);
			unpaired();
		} catch (e) {
			setError(formatError(e));
			setStranded(true);
			setBusy(false);
		}
	};

	return (
		<Page title="This phone" back={back}>
			{device && (
				<dl className="mb-6 grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
					<dt className="text-muted-foreground">Name</dt>
					<dd>{device.name}</dd>
					<dt className="text-muted-foreground">Role</dt>
					<dd>{device.role === 'owner' ? 'Owner' : 'Teammate'}</dd>
					<dt className="text-muted-foreground">Can</dt>
					<dd>{device.scopes.join(', ')}</dd>
					<dt className="text-muted-foreground">Key</dt>
					<dd className="break-all font-mono text-xs">{device.fingerprint}</dd>
				</dl>
			)}
			{error && (
				<p className="mb-4 text-sm text-destructive" role="alert">
					{error}
				</p>
			)}
			{confirming ? (
				<div className="flex flex-col gap-2">
					<p className="text-sm">
						{stranded
							? `${host.hostName} could not be told. Forget it on this phone? Its desk still lists this phone until revoked there.`
							: `Unpair from ${host.hostName}? To use it again, pair a new code from the desk.`}
					</p>
					<Button
						variant="destructive"
						className="h-12"
						disabled={busy}
						onClick={() => void unpair()}
					>
						{stranded ? 'Forget here' : 'Unpair'}
					</Button>
					<Button variant="outline" className="h-12" onClick={() => setConfirming(false)}>
						Cancel
					</Button>
				</div>
			) : (
				<Button variant="outline" className="h-12 w-full" onClick={() => setConfirming(true)}>
					Unpair this phone
				</Button>
			)}
		</Page>
	);
}
