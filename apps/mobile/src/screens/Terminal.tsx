import { formatError } from '@factorai/core-client';
import type { TerminalStatusDto } from '@factorai/types';
import { Button, Textarea } from '@factorai/ui';
import { Terminal as Xterm } from '@xterm/xterm';
import { useEffect, useRef, useState } from 'react';
import { bridge, type PairedHost } from '../lib/bridge';
import { KEYS, linesToRun, MAX_SEND, modified, sendBytes } from '../lib/keys';
import { Confirm } from './Confirm';
import { Page } from './Page';

const IDLE_MS = 10 * 60 * 1000;
/** A line the host refused for want of a lease within this long after Send is
 *  the one given back. */
const IN_DOUBT_MS = 5000;
const encoder = new TextEncoder();

/** The lease as this phone counts it, on its own clock from the answer. */
interface Lease {
	until: number;
	cap: number;
}

/** A terminal of the host (F52): read only until the input lease, which a
 *  phone with `input` opens with Type. Then a composer sends a line (Send =
 *  paste + Enter), live mode sends each key, and the key row sends the keys a
 *  phone keyboard lacks. The host enforces the lease (ADR-0145). */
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
	const term = useRef<Xterm | null>(null);
	const slot = useRef<{ readonly slot: number } | null>(null);
	const [lease, setLease] = useState<Lease | null>(null);
	const [text, setText] = useState('');
	const [live, setLive] = useState(false);
	const [ctrl, setCtrl] = useState(false);
	const [alt, setAlt] = useState(false);
	const [ask, setAsk] = useState(0);
	const [error, setError] = useState('');
	/** The last Send, while the host could still refuse it. */
	const lastSent = useRef<{ text: string; at: number } | null>(null);
	const canType = host.scopes.includes('input');
	const client = bridge.client(host.hostId);

	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const t = new Xterm({ disableStdin: true, fontSize: 12, convertEol: false });
		term.current = t;
		t.open(el);
		let detach: (() => void) | undefined;
		let gone = false;
		void client
			.attach(terminal.id, (bytes) => gone || t.write(bytes), { snapshot: true })
			.then((a) => {
				if (gone) return a.detach();
				slot.current = a;
				detach = a.detach;
			})
			.catch((e: unknown) => gone || t.write(`\r\n[could not attach: ${formatError(e)}]`));
		return () => {
			gone = true;
			detach?.();
			slot.current = null;
			term.current = null;
			t.dispose();
		};
	}, [client, terminal.id]);

	// The host dropped input sent without a lease: give back what was sent.
	useEffect(
		() =>
			client.on('leaseEnded', () => {
				setLease(null);
				setLive(false);
				const sent = lastSent.current;
				lastSent.current = null;
				// Only a line just sent, and never over a new draft.
				if (sent && Date.now() - sent.at < IN_DOUBT_MS) setText((t) => t || sent.text);
				setError('The lease ended. Unlock to type again.');
			}),
		[client],
	);

	/** False, with the reason shown, when the lease has run out here: the host
	 *  would drop the bytes. */
	const write = (data: string): boolean => {
		if (lease && Date.now() >= Math.min(lease.until, lease.cap)) {
			setLease(null);
			setLive(false);
			setError('The lease ended. Unlock to type again.');
			return false;
		}
		const s = slot.current;
		// The client drops a frame while it reconnects: say so, keep the text.
		if (!s || client.status().state !== 'connected') {
			setError('Not connected to the terminal: nothing was sent.');
			return false;
		}
		client.write(s.slot, encoder.encode(data));
		// The host extends the lease with each keystroke; so does this copy.
		setLease((l) => l && { ...l, until: Math.min(Date.now() + IDLE_MS, l.cap) });
		return true;
	};

	// Live mode: each key the keyboard sends, under the sticky modifiers.
	useEffect(() => {
		const t = term.current;
		if (!t || !live) return;
		t.options.disableStdin = false;
		t.focus();
		const sub = t.onData((d) => {
			write(modified(d, ctrl, alt));
			setCtrl(false);
			setAlt(false);
		});
		return () => {
			sub.dispose();
			t.options.disableStdin = true;
		};
	});

	const unlock = async () => {
		setError('');
		try {
			const { idleMs, capMs } = await bridge.lease(host.hostId);
			const now = Date.now();
			setLease({ until: now + idleMs, cap: now + capMs });
		} catch (e) {
			setError(`Could not unlock typing: ${formatError(e)}`);
		}
	};

	const leased = lease !== null;
	const bracketed = () => term.current?.modes.bracketedPasteMode ?? false;

	const send = (confirmed: boolean) => {
		setError('');
		const bytes = sendBytes(text, bracketed());
		if (encoder.encode(bytes).length > MAX_SEND) {
			return setError('Over 64 KiB: too long to send from the phone.');
		}
		const n = linesToRun(text, bracketed());
		if (n > 1 && !confirmed) return setAsk(n);
		setAsk(0);
		if (write(bytes)) {
			lastSent.current = { text, at: Date.now() };
			setText('');
		}
	};

	const key = (seq: string) => {
		write(alt ? `\x1b${seq}` : seq);
		setAlt(false);
	};

	return (
		<Page title={terminal.agent ?? 'Shell'} back={back}>
			<div className="flex h-full flex-col gap-2">
				<div ref={box} className="min-h-0 flex-1" data-testid="terminal" />
				{canType && !leased && (
					<Button className="h-12" onClick={() => void unlock()}>
						Type
					</Button>
				)}
				{/* Signed, with the host's own summary (ADR-0148). */}
				{host.scopes.includes('lifecycle') && !leased && (
					<Confirm
						hostId={host.hostId}
						method="terminal.kill"
						params={{ id: terminal.id }}
						label={terminal.kind === 'agent' ? 'End session' : 'Kill shell'}
						done={back}
					/>
				)}
				{canType && leased && (
					<>
						<div className="flex gap-1 overflow-x-auto" role="toolbar" aria-label="Keys">
							{/* Sticky: they change the next live key, so only in live mode. */}
							{live && (
								<>
									<Button
										variant={ctrl ? 'default' : 'outline'}
										aria-pressed={ctrl}
										className="h-12 shrink-0"
										onClick={() => setCtrl(!ctrl)}
									>
										Ctrl
									</Button>
									<Button
										variant={alt ? 'default' : 'outline'}
										aria-pressed={alt}
										className="h-12 shrink-0"
										onClick={() => setAlt(!alt)}
									>
										Alt
									</Button>
								</>
							)}
							{KEYS.map((k) => (
								<Button
									key={k.label}
									variant="outline"
									className="h-12 shrink-0"
									onClick={() => key(k.seq)}
								>
									{k.label}
								</Button>
							))}
						</div>
						{!live && (
							<Textarea
								aria-label="Line to send"
								rows={2}
								value={text}
								onChange={(e) => setText(e.target.value)}
							/>
						)}
						{ask > 0 ? (
							<div role="alertdialog" aria-label="Confirm" className="flex items-center gap-2">
								<p className="flex-1 text-sm">Run {ask} lines, one after another?</p>
								<Button autoFocus className="h-12" onClick={() => send(true)}>
									Run {ask} lines
								</Button>
								<Button variant="outline" className="h-12" onClick={() => setAsk(0)}>
									Cancel
								</Button>
							</div>
						) : (
							<div className="flex gap-2">
								<Button
									variant={live ? 'default' : 'outline'}
									aria-pressed={live}
									className="h-12"
									onClick={() => setLive(!live)}
								>
									Live keys
								</Button>
								{!live && (
									<Button className="h-12 flex-1" disabled={!text} onClick={() => send(false)}>
										Send
									</Button>
								)}
							</div>
						)}
					</>
				)}
				{error && (
					<p role="alert" className="text-sm text-destructive">
						{error}
					</p>
				)}
			</div>
		</Page>
	);
}
