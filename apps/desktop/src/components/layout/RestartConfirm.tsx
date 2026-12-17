import { useConversations } from '@store/conversations';
import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@locus/ui';
import { AlertTriangle } from 'lucide-react';
import { useState } from 'react';
import { restart } from '@hooks/useUpdater';
import { restartSentence } from '@lib/quitConfirm';
import { useTerminalStore } from '@store/terminalStore';
import { useUpdaterStore } from '@store/updaterStore';

/**
 * The one restart confirmation, for every door that can start one
 * (specs/05-features.md F14, ADR-0050).
 *
 * **Restarting is a quit.** `relaunch()` tears the process down and takes every
 * live PTY with it — but it never fires `CloseRequested`, so the quit guard
 * (ADR-0005) never sees it and a working Claude session would die without a
 * word. Hence this. Updating suspends the Claude sessions and stops the rest,
 * so the count it names is the working sessions: their turn is what is lost.
 *
 * It was `UpdateBadge`'s own dialog until the About section became a second
 * door (F29). One component now, mounted once by `AppShell` and opened through
 * `updaterStore.confirming`, because the door that gets added later is exactly
 * the one that would forget to ask. Radix portals it, so it stacks correctly
 * over the settings modal when About is what opened it.
 */
export function RestartConfirm() {
	const activeChat = useConversations(hasActiveChat);
	const confirming = useUpdaterStore((s) => s.confirming);
	const setConfirming = useUpdaterStore((s) => s.setConfirming);
	const state = useUpdaterStore((s) => s.state);
	const working = useTerminalStore(
		(s) => Object.values(s.bySession).filter((t) => t.status === 'working').length,
	);

	// Down while the core suspends its sessions, which takes seconds.
	const [restarting, setRestarting] = useState(false);

	const version = state.phase === 'ready' ? state.version : '';

	return (
		<Dialog open={confirming} onOpenChange={setConfirming}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<AlertTriangle className="size-5 text-destructive" />
						Restart to update?
					</DialogTitle>
					<DialogDescription>
						{restartSentence(version, working)}
						{activeChat && ' Updating stops all active Unified Chat requests.'}
					</DialogDescription>
				</DialogHeader>
				<DialogFooter>
					<Button variant="outline" onClick={() => setConfirming(false)}>
						Later
					</Button>
					<Button
						variant="destructive"
						disabled={restarting}
						onClick={() => {
							setRestarting(true);
							void restart().finally(() => setRestarting(false));
						}}
					>
						Update now
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * Start a restart from any surface: ask first while an agent session is live,
 * working or not, since updating suspends or stops them all; go straight there
 * when none is.
 */
export function requestRestart(needsConfirm: boolean): void {
	if (needsConfirm || hasActiveChat(useConversations.getState())) {
		useUpdaterStore.getState().setConfirming(true);
		return;
	}
	void restart();
}

function hasActiveChat(state: ReturnType<typeof useConversations.getState>) {
	return Object.values(state.chats).some((chat) => chat.busy || chat.waiting);
}
