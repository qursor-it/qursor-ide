import { formatError } from '@lib/errors';
import { invoke } from '@lib/tauri';
import {
	Button,
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogTrigger,
} from '@locus/ui';
import { useMutation, useQuery } from '@tanstack/react-query';
import { FileDiff } from 'lucide-react';
import { useState } from 'react';

type Props = { id: string; busy: boolean; onRestored: () => void };
type Review = { cwd: string; files: { path: string; diff: string; restorable: boolean }[] };

export function CheckpointReview(props: Props) {
	return (
		<Dialog key={props.id}>
			<DialogTrigger asChild>
				<Button size="sm" variant="outline" className="text-xs" disabled={props.busy}>
					<FileDiff />
					Review changes
				</Button>
			</DialogTrigger>
			<DialogContent className="flex max-h-[85vh] w-[94vw] max-w-3xl flex-col">
				<DialogTitle>Review changes</DialogTitle>
				<DialogDescription>
					Only small, tracked text files are covered. Older checkpoints expire as you work. All
					expire when you quit.
				</DialogDescription>
				<ReviewFiles {...props} />
			</DialogContent>
		</Dialog>
	);
}

function ReviewFiles({ id, busy, onRestored }: Props) {
	const [paths, select] = useState<string[]>([]);
	const review = useQuery({
		queryKey: ['chat-checkpoint', id],
		queryFn: () => invoke<Review>('chat_checkpoint_review', { id }),
		gcTime: 0,
		retry: false,
		networkMode: 'always',
		refetchOnWindowFocus: false,
		refetchOnReconnect: false,
	});
	const restore = useMutation({
		mutationFn: (paths: string[]) => invoke<void>('chat_checkpoint_restore', { id, paths }),
		networkMode: 'always',
		retry: false,
		onSuccess: onRestored,
		onSettled: async () => {
			select([]);
			await review.refetch();
		},
	});
	const eligible =
		review.data?.files.filter((file) => file.restorable).map((file) => file.path) ?? [];
	const disabled = busy || restore.isPending || review.isFetching;
	if (review.isPending) return <p role="status">Loading changes…</p>;
	if (review.isError)
		return (
			<div role="alert" className="space-y-2 text-sm">
				<p>{formatError(review.error)}</p>
				<Button size="sm" disabled={review.isFetching} onClick={() => void review.refetch()}>
					Retry
				</Button>
			</div>
		);
	return (
		<>
			<p className="break-all font-mono text-xs text-muted-foreground">{review.data.cwd}</p>
			{restore.isError && (
				<p role="alert" className="text-sm text-destructive">
					{formatError(restore.error)}
				</p>
			)}
			{restore.isSuccess && (
				<p role="status" className="text-sm">
					Restored{' '}
					{restore.variables.length === 1
						? restore.variables[0]
						: `${restore.variables.length} files`}
					.
				</p>
			)}
			{review.data.files.length === 0 ? (
				<p className="text-sm">No changes in the files covered by this checkpoint.</p>
			) : (
				<ul className="min-h-0 space-y-3 overflow-auto text-xs">
					{review.data.files.map(({ path, diff, restorable }) => (
						<li key={path} className="space-y-1">
							<div className="flex items-center justify-between gap-2">
								<code className="break-all">{path}</code>
								{restorable ? (
									<Button
										variant="ghost"
										size="sm"
										disabled={disabled}
										aria-label={`Undo changes to ${path}`}
										onClick={() => select([path])}
									>
										Undo
									</Button>
								) : (
									<span className="shrink-0 text-muted-foreground">Review only</span>
								)}
							</div>
							{diff && (
								<pre
									aria-label={`Changes to ${path}`}
									className="overflow-auto rounded-md border border-border bg-background py-1 font-mono leading-5"
								>
									{Array.from(diff.matchAll(/[^\n]*\n|[^\n]+$/g), ({ 0: line, index }) => (
										<span
											key={index}
											className={`block min-w-max px-2 ${
												line.startsWith('+')
													? 'bg-git-added/10 text-git-added'
													: line.startsWith('-')
														? 'bg-git-deleted/10 text-git-deleted'
														: 'text-muted-foreground'
											}`}
										>
											{line}
										</span>
									))}
								</pre>
							)}
						</li>
					))}
				</ul>
			)}
			<div className="flex justify-end gap-2">
				<DialogClose asChild>
					<Button size="sm" variant="ghost">
						Close
					</Button>
				</DialogClose>
				{eligible.length > 0 && (
					<Button size="sm" variant="outline" disabled={disabled} onClick={() => select(eligible)}>
						Undo all eligible files ({eligible.length})
					</Button>
				)}
			</div>
			<Dialog
				open={paths.length > 0}
				onOpenChange={(open) => {
					if (!open && !restore.isPending) select([]);
				}}
			>
				<DialogContent hideClose>
					<DialogTitle>Restore from checkpoint?</DialogTitle>
					<DialogDescription>
						This overwrites the files below. Changes since the checkpoint may include your own edits
						and edits made outside this chat. Those changes will be lost.
					</DialogDescription>
					<ul className="max-h-[35vh] overflow-auto break-all font-mono text-xs">
						{paths.map((path) => (
							<li key={path}>{path}</li>
						))}
					</ul>
					<div className="flex justify-end gap-2">
						<DialogClose asChild>
							<Button variant="outline" disabled={restore.isPending}>
								Cancel
							</Button>
						</DialogClose>
						<Button
							variant="destructive"
							disabled={disabled || !paths.length}
							onClick={() => restore.mutate(paths)}
						>
							{restore.isPending ? 'Restoring…' : 'Confirm undo'}
						</Button>
					</div>
				</DialogContent>
			</Dialog>
		</>
	);
}
