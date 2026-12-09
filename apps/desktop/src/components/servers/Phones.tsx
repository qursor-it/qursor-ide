import type {
	PhoneAuditRow,
	PhoneDevice,
	PhoneOffer,
	PhonePairRequest,
	PhoneStatus,
	Server,
} from '@factorai/types';
import {
	Button,
	Checkbox,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
	Input,
	Label,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
	toast,
} from '@factorai/ui';
import { coreClient } from '@lib/core/client';
import { formatError } from '@lib/errors';
import {
	endpointFor,
	FULL_CONTROL,
	isLoopback,
	PHONE_PORT,
	servedEndpoint,
	suggestBind,
	WATCH_AND_ANSWER,
} from '@lib/phones';
import { keepPhones, recordAllow, settleAllow, unknownDevices } from '@lib/phoneLedger';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { createContext, useContext, useEffect, useReducer, useRef, useState } from 'react';

const statusKey = (hostId: string) => ['phone-status', hostId] as const;
const devicesKey = (hostId: string) => ['phone-devices', hostId] as const;
const OTHER = '__other__';
/** The code a pairing dialog shows and has not decided, to cancel on close. */
const OpenOffer = createContext<{ current: string | null }>({ current: null });

function usePhoneStatus(hostId: string) {
	return useQuery({
		queryKey: statusKey(hostId),
		queryFn: () => coreClient(hostId).request<PhoneStatus>('phone.status'),
	});
}

/** F52 "Pair a phone…": open the listener if it is closed, pick a preset, show
 *  a code valid once, and allow the phone that scans it. */
export function PairPhoneDialog({
	server,
	onClose,
}: {
	server: Server | null;
	onClose: () => void;
}) {
	const open = useRef<string | null>(null);
	const close = () => {
		if (server && open.current) {
			coreClient(server.id)
				.request('phone.cancelOffer', { offerId: open.current })
				.catch(() => {});
		}
		open.current = null;
		onClose();
	};
	return (
		<Dialog open={server !== null} onOpenChange={(o) => !o && close()}>
			<DialogContent data-testid="pair-phone-dialog" className="max-w-lg">
				<OpenOffer.Provider value={open}>
					{server && <PairBody key={server.id} server={server} onClose={close} />}
				</OpenOffer.Provider>
			</DialogContent>
		</Dialog>
	);
}

function PairBody({ server, onClose }: { server: Server; onClose: () => void }) {
	const status = usePhoneStatus(server.id);
	return (
		<>
			<DialogHeader>
				<DialogTitle>Pair a phone with {server.name}</DialogTitle>
				<DialogDescription>
					Locus on the phone scans a code shown here. Nothing is paired until you allow it.
				</DialogDescription>
			</DialogHeader>
			{status.error ? (
				<p className="text-sm text-destructive">{formatError(status.error)}</p>
			) : status.isPending ? (
				<p className="text-sm text-muted-foreground">Asking the server…</p>
			) : !status.data.available ? (
				<p className="text-sm text-muted-foreground">
					This server's core does not serve phones. It has to run as a service (
					<code>qursor-core --service</code>).
				</p>
			) : !status.data.listening ? (
				<ListenerForm hostId={server.id} status={status.data} />
			) : (
				<OfferStep server={server} status={status.data} onClose={onClose} />
			)}
		</>
	);
}

/** The listener stays closed until the human opens it on an address (ADR-0140 §1). */
function ListenerForm({ hostId, status }: { hostId: string; status: PhoneStatus }) {
	const qc = useQueryClient();
	const candidates = status.candidates ?? [];
	const [choice, setChoice] = useState(() => (candidates.length ? suggestBind(candidates) : OTHER));
	const [typed, setTyped] = useState('');
	const [port, setPort] = useState(String(status.port ?? PHONE_PORT));
	const bind = choice === OTHER ? typed.trim() : choice;
	const portNumber = Number(port);
	const valid = bind !== '' && Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65536;
	const listen = useMutation({
		mutationFn: () =>
			coreClient(hostId).request<PhoneStatus>('phone.listen', { bind, port: portNumber }),
		onSuccess: (s) => qc.setQueryData(statusKey(hostId), s),
	});
	return (
		<form
			className="space-y-3"
			onSubmit={(e) => {
				e.preventDefault();
				if (valid) listen.mutate();
			}}
		>
			<p className="text-sm">
				The phone listener is closed. Open it on an address the phone can reach: a Tailscale or
				private one. Never on the internet.
			</p>
			<div className="grid grid-cols-[1fr_6rem] gap-2">
				<div className="space-y-1">
					<Label htmlFor="phone-bind">Address</Label>
					<Select value={choice} onValueChange={setChoice}>
						<SelectTrigger id="phone-bind" data-testid="phone-bind">
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{candidates.map((c) => (
								<SelectItem key={c.ip} value={c.ip}>
									{c.ip} ({c.iface}){isLoopback(c.ip) ? ', with tailscale serve' : ''}
								</SelectItem>
							))}
							<SelectItem value={OTHER}>Other address…</SelectItem>
						</SelectContent>
					</Select>
				</div>
				<div className="space-y-1">
					<Label htmlFor="phone-port">Port</Label>
					<Input
						id="phone-port"
						inputMode="numeric"
						value={port}
						onChange={(e) => setPort(e.target.value)}
					/>
				</div>
			</div>
			{choice === OTHER && (
				<Input
					aria-label="Other address"
					placeholder="100.101.2.3"
					value={typed}
					onChange={(e) => setTyped(e.target.value)}
				/>
			)}
			{listen.error && <p className="text-sm text-destructive">{formatError(listen.error)}</p>}
			<DialogFooter>
				<Button type="submit" disabled={!valid || listen.isPending} data-testid="phone-listen">
					Open the listener
				</Button>
			</DialogFooter>
		</form>
	);
}

type Role = 'owner' | 'teammate';

function OfferStep({
	server,
	status,
	onClose,
}: {
	server: Server;
	status: PhoneStatus;
	onClose: () => void;
}) {
	const [role, setRole] = useState<Role>('owner');
	const [teammateInput, setTeammateInput] = useState(false);
	const [served, setServed] = useState('');
	const direct = endpointFor(status.bind ?? '127.0.0.1', status.port ?? PHONE_PORT);
	const endpoint = direct ?? servedEndpoint(served);
	const preset =
		role === 'owner'
			? FULL_CONTROL
			: teammateInput
				? [...WATCH_AND_ANSWER, 'input' as const]
				: WATCH_AND_ANSWER;
	// No offer above the host's cap (F52): the core would refuse it.
	const scopes = status.cap ? preset.filter((s) => status.cap?.includes(s)) : preset;
	const offer = useMutation({
		mutationFn: () =>
			coreClient(server.id).request<PhoneOffer>('phone.offer', {
				role,
				scopes,
				// By code point: a split emoji is a lone surrogate the core cannot parse.
				hostName: Array.from(server.name).slice(0, 64).join(''),
				endpoints: [endpoint],
				teammateInput: role === 'teammate' && teammateInput,
			}),
	});
	if (offer.data) {
		return (
			<CodeStep
				hostId={server.id}
				offer={offer.data}
				onAgain={() => offer.reset()}
				onClose={onClose}
			/>
		);
	}
	return (
		<form
			className="space-y-3"
			onSubmit={(e) => {
				e.preventDefault();
				if (endpoint) offer.mutate();
			}}
		>
			<p className="text-xs text-muted-foreground">
				Listening on {status.bind}:{status.port}. Host key {status.hostKeyFingerprint}.
			</p>
			{direct === null && (
				<div className="space-y-1">
					<Label htmlFor="phone-served">tailscale serve URL</Label>
					<Input
						id="phone-served"
						placeholder="wss://box.tailnet.ts.net/locus/1"
						value={served}
						onChange={(e) => setServed(e.target.value)}
					/>
					<p className="text-xs text-muted-foreground">
						The listener is on loopback: the phone reaches it through <code>tailscale serve</code>.
					</p>
				</div>
			)}
			<div className="space-y-1">
				<Label htmlFor="phone-role">Whose phone</Label>
				<Select value={role} onValueChange={(v) => setRole(v as Role)}>
					<SelectTrigger id="phone-role" data-testid="phone-role">
						<SelectValue />
					</SelectTrigger>
					<SelectContent>
						<SelectItem value="owner">Mine: full control</SelectItem>
						<SelectItem value="teammate">A teammate's: watch and answer</SelectItem>
					</SelectContent>
				</Select>
			</div>
			{role === 'teammate' && (
				<div className="flex items-start gap-2">
					<Checkbox
						id="phone-teammate-input"
						checked={teammateInput}
						onCheckedChange={(v) => setTeammateInput(v === true)}
					/>
					<Label htmlFor="phone-teammate-input" className="text-sm leading-snug font-normal">
						Let it type in terminals. What it types runs as this server's user, with all of its
						access.
					</Label>
				</div>
			)}
			<p className="text-xs text-muted-foreground" data-testid="phone-scopes">
				It will be able to: {scopes.join(', ')}.
			</p>
			{offer.error && <p className="text-sm text-destructive">{formatError(offer.error)}</p>}
			<DialogFooter>
				<Button type="submit" disabled={!endpoint || offer.isPending} data-testid="phone-show-code">
					Show the code
				</Button>
			</DialogFooter>
		</form>
	);
}

/** The code, then the phone that scanned it: Allow or Deny (ADR-0142 §3). */
function CodeStep({
	hostId,
	offer,
	onAgain,
	onClose,
}: {
	hostId: string;
	offer: PhoneOffer;
	onAgain: () => void;
	onClose: () => void;
}) {
	const qc = useQueryClient();
	const [request, setRequest] = useState<PhonePairRequest | null>(null);
	const [expired, setExpired] = useState(false);
	useEffect(
		() =>
			coreClient(hostId).on('phonePairRequest', (r) => {
				if (r.offerId === offer.offerId) setRequest(r);
			}),
		[hostId, offer.offerId],
	);
	useEffect(() => {
		const t = setTimeout(() => setExpired(true), Math.max(0, offer.expiresAt * 1000 - Date.now()));
		return () => clearTimeout(t);
	}, [offer.expiresAt]);
	// The dialog cancels it when it closes undecided (F52). Not an effect's
	// cleanup: React runs those on a mount as well, in development.
	const open = useContext(OpenOffer);
	useEffect(() => {
		open.current = offer.offerId;
	}, [open, offer.offerId]);
	const decide = useMutation({
		mutationFn: (allow: boolean) => {
			open.current = null;
			// Into this desktop's ledger before the call: the core tells every
			// desktop, this one too, before it answers (ADR-0142 §5).
			if (allow && request) recordAllow(hostId, request.fingerprint);
			return coreClient(hostId).request<PhoneDevice | null>('phone.allow', {
				offerId: offer.offerId,
				allow,
			});
		},
		// Only an answer settles it: after an error the phone may be paired.
		onSuccess: (device) => {
			if (request) settleAllow(hostId, request.fingerprint, device?.id ?? null);
		},
		onSettled: () => {
			void qc.invalidateQueries({ queryKey: devicesKey(hostId) });
		},
	});

	if (decide.isSuccess) {
		return (
			<>
				<p className="text-sm" data-testid="phone-pair-result">
					{decide.data ? `${decide.data.name} is paired.` : 'The phone was denied.'}
				</p>
				<DialogFooter>
					<Button onClick={onClose}>Done</Button>
				</DialogFooter>
			</>
		);
	}
	if (request) {
		return (
			<div className="space-y-3" data-testid="phone-pair-request">
				<p className="text-sm">
					<span className="font-medium">{request.deviceName}</span> wants to pair.
				</p>
				<p className="text-sm">
					Key fingerprint <code className="break-all">{request.fingerprint}</code>
				</p>
				<p className="text-xs text-muted-foreground">
					Allow it only if Locus on your phone shows the same fingerprint.
				</p>
				{decide.error && <p className="text-sm text-destructive">{formatError(decide.error)}</p>}
				<DialogFooter>
					<Button
						variant="outline"
						onClick={() => decide.mutate(false)}
						disabled={decide.isPending}
					>
						Deny
					</Button>
					<Button onClick={() => decide.mutate(true)} disabled={decide.isPending}>
						Allow
					</Button>
				</DialogFooter>
			</div>
		);
	}
	return (
		<div className="space-y-3">
			{expired ? (
				<p className="text-sm text-muted-foreground">This code expired.</p>
			) : (
				<>
					{/* Black on white with a quiet zone in every theme: scanners need it (DESIGN.md). */}
					<div
						className="mx-auto w-fit rounded bg-white p-2"
						data-testid="phone-qr"
						role="img"
						aria-label="Pairing code for Locus"
					>
						<QRCodeSVG
							value={offer.url}
							level="M"
							marginSize={4}
							size={224}
							bgColor="#ffffff"
							fgColor="#000000"
						/>
					</div>
					<p className="text-center text-xs text-muted-foreground">
						Scan it with Locus. It works once, for 10 minutes, while this window stays open.
					</p>
				</>
			)}
			<DialogFooter>
				{expired && <Button onClick={onAgain}>New code</Button>}
				<Button variant="outline" onClick={onClose}>
					Cancel
				</Button>
			</DialogFooter>
		</div>
	);
}

/** F52 "Phones…": the host's devices, their scopes, last use and activity, with
 *  Revoke; and the listener, which can be closed here. */
export function PhonesDialog({ server, onClose }: { server: Server | null; onClose: () => void }) {
	return (
		<Dialog open={server !== null} onOpenChange={(o) => !o && onClose()}>
			<DialogContent data-testid="phones-dialog" className="max-w-2xl">
				{server && <PhonesBody key={server.id} server={server} />}
			</DialogContent>
		</Dialog>
	);
}

function PhonesBody({ server }: { server: Server }) {
	const qc = useQueryClient();
	const host = coreClient(server.id);
	const status = usePhoneStatus(server.id);
	const devices = useQuery({
		queryKey: devicesKey(server.id),
		queryFn: () => host.request<PhoneDevice[]>('phone.devices'),
	});
	const close = useMutation({
		mutationFn: () => host.request<PhoneStatus>('phone.listen', { bind: null }),
		onSuccess: (s) => qc.setQueryData(statusKey(server.id), s),
	});
	const live = (devices.data ?? []).filter((d) => d.revokedAt === null);
	const revoked = (devices.data ?? []).filter((d) => d.revokedAt !== null);
	// The ledger is not React state: a keep re-renders by hand.
	const [, kept] = useReducer((n: number) => n + 1, 0);
	const unknown = new Set(unknownDevices(server.id, devices.data ?? []).map((d) => d.id));
	return (
		<>
			<DialogHeader>
				<DialogTitle>Phones on {server.name}</DialogTitle>
				<DialogDescription>
					Each phone reaches this server with the scopes it was given. Revoke one to close it now.
				</DialogDescription>
			</DialogHeader>
			{status.data?.listening ? (
				<div className="flex items-center justify-between gap-2 text-sm">
					<span>
						Listening on {status.data.bind}:{status.data.port}
					</span>
					<Button
						variant="outline"
						size="sm"
						disabled={close.isPending}
						onClick={() => close.mutate()}
					>
						Close the listener
					</Button>
				</div>
			) : status.data?.available ? (
				<p className="text-sm text-muted-foreground">
					The listener is closed: no phone can connect.
				</p>
			) : null}
			{close.error && <p className="text-sm text-destructive">{formatError(close.error)}</p>}
			{devices.error ? (
				<p className="text-sm text-destructive">{formatError(devices.error)}</p>
			) : devices.isPending ? (
				<p className="text-sm text-muted-foreground">Asking the server…</p>
			) : live.length === 0 && revoked.length === 0 ? (
				<p className="text-sm text-muted-foreground">No phone is paired.</p>
			) : (
				<>
					{unknown.size > 0 && (
						<div
							className="flex items-center justify-between gap-2 rounded border border-destructive/40 p-2 text-sm"
							data-testid="phones-unknown"
						>
							<span>
								{unknown.size === 1 ? 'One phone was' : `${unknown.size} phones were`} paired
								without this desktop. Revoke any you do not recognise.
							</span>
							<Button
								variant="outline"
								size="sm"
								onClick={() => {
									keepPhones(server.id, devices.data ?? []);
									toast.dismiss(`unknown-phones-${server.id}`);
									for (const id of unknown) toast.dismiss(`unknown-phone-${server.id}-${id}`);
									kept();
								}}
							>
								Keep these phones
							</Button>
						</div>
					)}
					<ul className="max-h-96 space-y-2 overflow-y-auto">
						{[...live, ...revoked].map((d) => (
							<DeviceRow key={d.id} hostId={server.id} device={d} unknown={unknown.has(d.id)} />
						))}
					</ul>
				</>
			)}
		</>
	);
}

const when = (seconds: number) => new Date(seconds * 1000).toLocaleString();

function DeviceRow({
	hostId,
	device,
	unknown,
}: {
	hostId: string;
	device: PhoneDevice;
	unknown: boolean;
}) {
	const qc = useQueryClient();
	const [confirming, setConfirming] = useState(false);
	const [showAudit, setShowAudit] = useState(false);
	const revoke = useMutation({
		mutationFn: () => coreClient(hostId).request('phone.revoke', { deviceId: device.id }),
		onSuccess: () => {
			toast.dismiss(`unknown-phone-${hostId}-${device.id}`);
			return qc.invalidateQueries({ queryKey: devicesKey(hostId) });
		},
	});
	const audit = useQuery({
		queryKey: ['phone-audit', hostId, device.id],
		queryFn: () =>
			coreClient(hostId).request<PhoneAuditRow[]>('phone.audit', {
				deviceId: device.id,
				limit: 50,
			}),
		enabled: showAudit,
	});
	const revoked = device.revokedAt !== null;
	return (
		<li
			className={`rounded border p-2 text-sm ${revoked ? 'opacity-60' : ''}`}
			data-testid={`phone-device-${device.id}`}
		>
			<div className="flex items-center justify-between gap-2">
				<div className="min-w-0">
					<div className="font-medium">
						{device.name}{' '}
						<span className="text-xs font-normal text-muted-foreground">
							{device.role === 'owner' ? 'yours' : "a teammate's"}
						</span>
						{unknown && (
							<span className="ml-2 text-xs font-normal text-destructive">
								Paired without this desktop
							</span>
						)}
					</div>
					<div className="text-xs text-muted-foreground">
						{revoked
							? `Revoked ${when(device.revokedAt ?? 0)}${device.revokedReason ? `: ${device.revokedReason}` : ''}`
							: `${device.scopes.join(', ')} · last used ${when(device.lastUsedAt)}`}
					</div>
					<code className="block truncate text-xs text-muted-foreground">{device.fingerprint}</code>
				</div>
				<div className="flex shrink-0 gap-1">
					<Button
						variant="ghost"
						size="sm"
						aria-expanded={showAudit}
						onClick={() => setShowAudit((v) => !v)}
					>
						Activity
					</Button>
					{!revoked &&
						(confirming ? (
							<>
								<Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>
									Keep
								</Button>
								<Button
									variant="destructive"
									size="sm"
									disabled={revoke.isPending}
									onClick={() => revoke.mutate()}
								>
									Revoke {device.name}
								</Button>
							</>
						) : (
							<Button variant="outline" size="sm" onClick={() => setConfirming(true)}>
								Revoke
							</Button>
						))}
				</div>
			</div>
			{revoke.error && <p className="text-destructive">{formatError(revoke.error)}</p>}
			{showAudit && (
				<div className="mt-2 border-t pt-2 text-xs">
					{audit.error ? (
						<p className="text-destructive">{formatError(audit.error)}</p>
					) : audit.isPending ? (
						<p className="text-muted-foreground">Asking the server…</p>
					) : audit.data.length === 0 ? (
						<p className="text-muted-foreground">No calls yet.</p>
					) : (
						<ul className="max-h-40 overflow-y-auto font-mono">
							{audit.data.map((r) => (
								<li key={r.id}>
									{when(r.at)} {r.method} {r.result}
								</li>
							))}
						</ul>
					)}
				</div>
			)}
		</li>
	);
}
