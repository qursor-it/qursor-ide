import { toast } from '@factorai/ui';
import { useEffect } from 'react';
import { cmd, events } from '@lib/tauri';
import { useGitModeStore } from '@store/gitModeStore';
import { useServerStore } from '@store/serverStore';

/**
 * Agent activity in SSH terminals (F46), heard wherever the window is: which
 * command an agent is running, and the commands waiting for the human's
 * confirmation. Mounted once, in the app shell.
 */
export function useServerEvents() {
	useEffect(() => {
		const offs: (() => void)[] = [];
		let gone = false;
		const keep = (p: Promise<() => void>) =>
			p.then((off) => {
				if (gone) off();
				else offs.push(off);
			});
		keep(
			events.onAgentTerminalRun((e) =>
				useServerStore.getState().setRunning(e.terminalId, e.running ? e.command : null),
			),
		);
		// Cards shown before the last reconnect: one the core announces again is
		// back, not new.
		let shown = new Set<string>();
		keep(
			events.onCoreConnected(() => {
				// The core announces every confirmation still waiting to a renderer
				// that joins; one that ended while the socket was down is not among them.
				shown = new Set(useServerStore.getState().confirms.map((c) => c.id));
				useServerStore.setState({ confirms: [] });
			}),
		);
		keep(
			events.onAgentTerminalConfirm((c) => {
				// One created as a renderer joins can come both ways.
				if (useServerStore.getState().confirms.some((x) => x.id === c.id)) return;
				useServerStore.getState().addConfirm(c);
				if (shown.has(c.id)) return;
				const s = useServerStore.getState();
				const visible =
					useGitModeStore.getState().mode === 'servers' &&
					s.tabs.find((t) => t.key === s.active)?.terminalId === c.terminalId;
				if (!visible) {
					toast(`An agent asks to run a command on ${c.serverName}`, {
						description: c.command,
						action: {
							label: 'Show',
							onClick: () => {
								const tab = useServerStore
									.getState()
									.tabs.find((t) => t.terminalId === c.terminalId);
								if (tab) useServerStore.getState().activate(tab.key);
								useGitModeStore.getState().setMode('servers');
							},
						},
					});
				}
			}),
		);
		return () => {
			gone = true;
			for (const off of offs) off();
		};
	}, []);
}

/** Answer a confirmation and take it off screen. */
export function answerConfirm(id: string, run: boolean, command?: string) {
	useServerStore.getState().removeConfirm(id);
	cmd.agentTerminalAnswer(id, run, command).catch(() => {});
}
