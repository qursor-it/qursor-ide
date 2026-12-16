import {
	Button,
	Dialog,
	DialogContent,
	DialogDescription,
	DialogTitle,
	DialogFooter,
	IconButton,
} from '@locus/ui';
import { GitFork, History } from 'lucide-react';
import { useState } from 'react';
import { CheckpointReview } from './CheckpointReview';
export function ExchangeActions({
	checkpoint,
	busy,
	later,
	fork,
	rewind,
	restored,
}: {
	checkpoint?: string;
	busy: boolean;
	later: boolean;
	fork: () => void;
	rewind: () => void;
	restored: () => void;
}) {
	const [confirm, setConfirm] = useState(false);
	return (
		<div className="flex items-center gap-1 pl-6">
			{checkpoint && <CheckpointReview id={checkpoint} busy={busy} onRestored={restored} />}
			<div className="ml-auto flex items-center gap-1 opacity-70 hover:opacity-100 focus-within:opacity-100">
				<IconButton
					title="Fork chat here"
					aria-label="Fork chat here"
					size="sm"
					disabled={busy}
					onClick={fork}
				>
					<GitFork />
				</IconButton>
				{later && (
					<IconButton
						title="Rewind conversation here"
						aria-label="Rewind conversation here"
						disabled={busy}
						size="sm"
						onClick={() => setConfirm(true)}
					>
						<History />
					</IconButton>
				)}
			</div>
			<Dialog open={confirm} onOpenChange={setConfirm}>
				<DialogContent>
					<DialogTitle>Rewind conversation?</DialogTitle>
					<DialogDescription>
						Remove later messages in this thread and disconnect its native sessions. Files and other
						threads stay unchanged. Fork instead to keep both histories.
					</DialogDescription>
					<DialogFooter>
						<Button variant="outline" onClick={() => setConfirm(false)}>
							Cancel
						</Button>
						<Button
							disabled={busy}
							variant="destructive"
							onClick={() => {
								rewind();
								setConfirm(false);
							}}
						>
							Rewind
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</div>
	);
}
