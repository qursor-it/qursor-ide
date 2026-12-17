import { Button, Checkbox, toast } from '@locus/ui';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@locus/ui';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { formatError } from '@lib/errors';
import {
	keepOrStopSentence,
	type LiveCounts,
	quitConfirmSentence,
	staleQuitSentence,
} from '@lib/quitConfirm';
import { cmd, events } from '@lib/tauri';

/**
 * Listens for `app:quit-requested` (fired from Rust when the user tries to
 * close the window **with an agent session live** and no choice remembered, or
 * with locus-core not answering: `stale`). Where Rust says the core can outlive
 * the app (`keepSupported`: Windows, and a core out of the app's job, issue #17)
 * the sessions can be left running in it; elsewhere quitting stops them
 * (ADR-0005, ADR-0020).
 *
 * The gate is Rust's, not this component's: a close with only shells never
 * emits the event at all, and Rust stops them itself on the way out. So there
 * is no `needsQuitConfirm` call here — by the time this hears anything, the
 * answer was yes. "Remember my choice" writes `quitSessions`, which Rust reads
 * at the next close.
 */
export function QuitConfirm() {
	const [open, setOpen] = useState(false);
	const [counts, setCounts] = useState<LiveCounts>({ live: 0, working: 0 });
	const [chatActive, setChatActive] = useState(false);
	const [agents, setAgents] = useState(0);
	const [stale, setStale] = useState(false);
	const [remember, setRemember] = useState(false);
	const [keepSupported, setKeepSupported] = useState(false);
	const [sharesJob, setSharesJob] = useState(false);

	useEffect(() => {
		let unlisten: (() => void) | undefined;
		events
			.onQuitRequested((p) => {
				setCounts({ live: p.liveCount, working: p.workingCount });
				setChatActive(p.chatActive);
				setAgents(p.agentCount);
				setStale(p.stale);
				setKeepSupported(p.keepSupported);
				setSharesJob(p.coreSharesAppJob);
				setRemember(false);
				setOpen(true);
			})
			.then((fn) => {
				unlisten = fn;
			});
		return () => unlisten?.();
	}, []);

	const quit = async (choice: 'keep' | 'stop') => {
		// The choice is written first, like Settings' Save: a failed write leaves
		// the dialog open with the reason, rather than quitting with it unsaved.
		if (remember) {
			try {
				await cmd.setSetting('quitSessions', choice);
			} catch (e) {
				toast.error(`Could not remember the choice: ${formatError(e)}`);
				return;
			}
		}
		setOpen(false);
		await (choice === 'keep' ? cmd.appQuitKeep() : cmd.appQuitConfirmed());
	};

	return (
		<Dialog open={open} onOpenChange={setOpen}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-5 text-destructive" />
						Quit Locus?
					</DialogTitle>
					<DialogDescription>
						{chatActive && 'Quitting stops all active Unified Chat requests. '}
						{chatActive && !counts.live && !stale
							? null
							: keepSupported
								? keepOrStopSentence(agents, stale)
								: `${stale ? staleQuitSentence(counts.live) : quitConfirmSentence(counts, 'Quitting')} This cannot be undone.`}
					</DialogDescription>
				</DialogHeader>
				{sharesJob && (
					<p className="text-muted-foreground text-xs">
						Sessions can't outlive the app while the core runs inside its launcher's job.
					</p>
				)}
				{!chatActive && (
					<div className="flex items-center gap-1.5 text-secondary-foreground text-sm">
						<Checkbox
							id="quit-remember"
							checked={remember}
							onCheckedChange={(v) => setRemember(v === true)}
						/>
						<label htmlFor="quit-remember">Remember my choice</label>
					</div>
				)}
				<DialogFooter>
					<Button variant="outline" onClick={() => setOpen(false)}>
						Cancel
					</Button>
					{keepSupported && (
						<Button variant="outline" onClick={() => quit('keep')}>
							{chatActive ? 'Keep terminals and stop chats' : 'Leave them running'}
						</Button>
					)}
					<Button variant="destructive" onClick={() => quit('stop')}>
						Stop all
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
