import { Button } from '@locus/ui';
import { useStartGitAgentSession } from '@hooks/useStartGitAgentSession';
import { resolveConflictsPrompt } from '@lib/gitPrompts';
import { relativeToRoot } from '@lib/paths';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';
import { useConversations } from '@store/conversations';
import { isLooseRepo, useGitModeStore } from '@store/gitModeStore';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useRef, useState } from 'react';
import { useGitOp } from './useGitOp';
import { useQuickAgent } from './useQuickAgent';

const SMALL = 'h-6 px-2 text-xs';
const ABORT = {
	merge: 'mergeAbort',
	rebase: 'rebaseAbort',
	cherryPick: 'cherryPickAbort',
	revert: 'revertAbort',
} as const;
const CONTINUE = {
	rebase: 'rebaseContinue',
	cherryPick: 'cherryPickContinue',
	revert: 'revertContinue',
} as const;

/**
 * In-progress merge or rebase: red while files conflict, green once they are
 * resolved, and after a finished rebase an `Undo rebase` (specs/05-features.md
 * F35). The agent only ever starts from the button here.
 */
export function ConflictBanner({ dir, projectId }: { dir: string; projectId: string }) {
	const { run, running } = useGitOp(dir);
	const startAgent = useStartGitAgentSession();
	const quick = useQuickAgent(dir);
	const navigate = useNavigate();
	const preRebase = useGitModeStore((s) => s.preRebase[dir]);
	const setPreRebase = useGitModeStore((s) => s.setPreRebase);
	const origins = useGitModeStore((s) => s.origin);
	const chatId = useConversations((s) =>
		Object.keys(origins)
			.reverse()
			.find((id) => origins[id]?.dir === dir && s.chats[id]?.projectId === projectId),
	);
	const stateQ = useQuery({
		queryKey: queryKeys.gitRepoState(dir),
		queryFn: () => cmd.gitRepoState(dir),
		refetchInterval: 3_000,
	});
	const refsQ = useQuery({ queryKey: queryKeys.gitRefs(dir), queryFn: () => cmd.gitRefs(dir) });
	const statusQ = useQuery({
		queryKey: queryKeys.gitStatus(dir),
		queryFn: () => cmd.gitStatus(dir),
	});
	// The commit a cherry-pick or revert is applying, named in the banner.
	const picked =
		stateQ.data?.op === 'cherryPick' || stateQ.data?.op === 'revert' ? stateQ.data.theirs : null;
	const pickedQ = useQuery({
		queryKey: queryKeys.gitCommit(dir, picked ?? ''),
		queryFn: () => cmd.gitCommit(dir, picked ?? ''),
		enabled: picked !== null,
	});
	// The files this operation conflicted on, kept once they stop conflicting so
	// the green banner can list what was resolved.
	const seen = useRef<{ op: string; files: string[] }>({ op: 'none', files: [] });
	const [refused, setRefused] = useState<string | null>(null);

	const state = stateQ.data;
	if (!state) return null;
	if (state.op === 'none') seen.current = { op: 'none', files: [] };
	else if (state.conflicted.length > 0) seen.current = { op: state.op, files: state.conflicted };

	if (
		state.op === 'merge' ||
		state.op === 'rebase' ||
		state.op === 'cherryPick' ||
		state.op === 'revert'
	) {
		const op = state.op;
		const name = { merge: 'merge', rebase: 'rebase', cherryPick: 'cherry-pick', revert: 'revert' }[
			op
		];
		const label = name.charAt(0).toUpperCase() + name.slice(1);
		const current = refsQ.data?.head ?? 'HEAD';
		const theirs =
			refsQ.data?.local.find((b) => b.sha === state.theirs)?.name ??
			state.theirs?.slice(0, 8) ??
			'the other branch';
		const subject = picked ? pickedQ.data?.subject : undefined;
		const what = subject ? `${label} of ${theirs} "${subject}"` : label;
		const rel = (files: string[]) => files.map((f) => relativeToRoot(f, dir));
		const abort = (
			<Button
				variant="outline"
				size="sm"
				className={SMALL}
				disabled={running}
				onClick={() =>
					run(
						{ kind: ABORT[op] },
						{ confirm: `Abort the ${name}? Everything it did so far is undone.` },
					)
				}
			>
				Abort {name}
			</Button>
		);

		if (state.conflicted.length > 0) {
			return (
				<div
					data-testid="conflict-banner"
					className="shrink-0 border-b border-border bg-destructive/10 px-3 py-1.5 text-sm"
				>
					<div className="flex items-center gap-2">
						<span className="min-w-0 flex-1 text-destructive">
							{what} stopped: {state.conflicted.length} file
							{state.conflicted.length === 1 ? '' : 's'} conflict.
						</span>
						{!isLooseRepo(projectId) && (
							<Button
								size="sm"
								className={SMALL}
								onClick={() =>
									void startAgent(
										projectId,
										dir,
										`Resolve ${name} conflicts`,
										resolveConflictsPrompt({ op, current, theirs, files: rel(state.conflicted) }),
									)
								}
							>
								✦ Resolve with agent
							</Button>
						)}
						{abort}
					</div>
					<ul className="mt-1">
						{state.conflicted.map((f) => (
							<li key={f} className="flex items-center gap-1.5 text-xs">
								<span className="min-w-0 flex-1 truncate font-mono text-secondary-foreground">
									{relativeToRoot(f, dir)}
								</span>
								{quick.enabled && (
									<Button
										variant="ghost"
										size="sm"
										className={SMALL}
										disabled={quick.busy}
										onClick={() =>
											void quick.show(`Explain ${relativeToRoot(f, dir)}`, {
												kind: 'explainConflict',
												path: relativeToRoot(f, dir),
											})
										}
									>
										✦ Explain this conflict
									</Button>
								)}
								{/* In a rebase git's "ours" is the branch being rebased onto, so
								    "mine" is git's --theirs there. */}
								<Button
									variant="ghost"
									size="sm"
									className={SMALL}
									disabled={running}
									onClick={() => run({ kind: 'checkoutSide', path: f, theirs: op === 'rebase' })}
								>
									Use mine
								</Button>
								<Button
									variant="ghost"
									size="sm"
									className={SMALL}
									disabled={running}
									onClick={() => run({ kind: 'checkoutSide', path: f, theirs: op !== 'rebase' })}
								>
									Use theirs
								</Button>
							</li>
						))}
					</ul>
				</div>
			);
		}

		return (
			<div
				data-testid="resolved-banner"
				className="flex shrink-0 items-center gap-2 border-b border-border bg-emerald-500/10 px-3 py-1.5 text-sm"
			>
				<span className="min-w-0 flex-1 truncate text-emerald-300">
					{seen.current.files.length > 0
						? `✦ Resolved: ${rel(seen.current.files).join(', ')}`
						: 'No conflicts left.'}
				</span>
				<Button
					size="sm"
					className={SMALL}
					disabled={running}
					onClick={() =>
						run(
							op === 'merge'
								? { kind: 'commit', message: '', amend: false }
								: { kind: CONTINUE[op] },
						)
					}
				>
					{op === 'merge' ? 'Confirm merge commit' : `Continue ${name}`}
				</Button>
				{abort}
				{chatId && (
					<Button
						variant="outline"
						size="sm"
						className={SMALL}
						onClick={() => {
							useGitModeStore.getState().setMode('sessions');
							void navigate({
								to: '/projects/$projectId/chats/$chatId',
								params: { projectId, chatId },
							});
						}}
					>
						Open chat
					</Button>
				)}
			</div>
		);
	}

	// A rebase that ran to the end: say how to take it back.
	if (state.op === 'none' && preRebase && refsQ.data?.headSha && refsQ.data.headSha !== preRebase) {
		return (
			<div
				data-testid="rebase-done-banner"
				className="flex shrink-0 items-center gap-2 border-b border-border bg-emerald-500/10 px-3 py-1.5 text-sm"
			>
				<span className="min-w-0 flex-1 truncate text-emerald-300">
					{refused ?? 'Rebase finished.'}
				</span>
				<Button
					variant="outline"
					size="sm"
					className={SMALL}
					disabled={running}
					onClick={async () => {
						if ((statusQ.data?.changes.length ?? 0) > 0) {
							setRefused('Undo rebase refused: commit or stash your changes first.');
							return;
						}
						setRefused(null);
						const result = await run(
							{ kind: 'resetHardTo', sha: preRebase },
							{ confirm: 'Undo the rebase? The branch goes back to where it was before it.' },
						);
						if (result?.ok) setPreRebase(dir, null);
					}}
				>
					Undo rebase
				</Button>
				<Button
					variant="ghost"
					size="sm"
					className={SMALL}
					onClick={() => {
						setRefused(null);
						setPreRebase(dir, null);
					}}
				>
					Dismiss
				</Button>
			</div>
		);
	}
	return null;
}
