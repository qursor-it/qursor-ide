import { Button, IconButton, Textarea } from '@locus/ui';
import { ArrowUp, ArrowDown, Pencil, X } from 'lucide-react';
import { useState } from 'react';
export type Queued = { id: string; text: string; scope: string; share: boolean };
export function FollowUps({
	items,
	update,
	paused,
	hold,
	resume,
	canResume,
}: {
	items: Queued[];
	update: (items: Queued[]) => void;
	paused: boolean;
	hold: () => void;
	resume: () => void;
	canResume: boolean;
}) {
	const [editing, edit] = useState<string>();
	const [value, setValue] = useState('');
	if (!items.length) return null;
	function move(i: number, j: number) {
		const next = items.slice();
		[next[i], next[j]] = [next[j], next[i]];
		update(next);
	}
	return (
		<section
			aria-label="Queued messages"
			className="max-h-40 overflow-auto border-t border-border py-1 text-xs"
		>
			<div className="flex items-center gap-2 text-muted-foreground">
				Queued · {items.length}
				{paused && (
					<>
						<span>Paused</span>
						<Button variant="ghost" size="sm" disabled={!canResume || !!editing} onClick={resume}>
							Resume queue
						</Button>
						{!canResume && <span>Restore the original model, mode and checkout to resume.</span>}
					</>
				)}
			</div>
			{items.map((item, i) => (
				<div key={item.id} className="flex items-center gap-1">
					{editing === item.id ? (
						<>
							<Textarea
								className="min-h-8 font-mono text-xs"
								aria-label="Queued text"
								value={value}
								onChange={(e) => setValue(e.target.value)}
							/>
							<Button
								size="sm"
								disabled={!value.trim() || new TextEncoder().encode(value).length > 64000}
								onClick={() => {
									update(items.map((q) => (q.id === item.id ? { ...q, text: value } : q)));
									edit(undefined);
								}}
							>
								Save
							</Button>
							<Button size="sm" variant="ghost" onClick={() => edit(undefined)}>
								Cancel
							</Button>
						</>
					) : (
						<>
							<span className="min-w-0 flex-1 truncate font-mono" title={item.text}>
								{item.text}
							</span>
							<IconButton aria-label="Move up" disabled={!i} onClick={() => move(i, i - 1)}>
								<ArrowUp />
							</IconButton>
							<IconButton
								aria-label="Move down"
								disabled={i === items.length - 1}
								onClick={() => move(i, i + 1)}
							>
								<ArrowDown />
							</IconButton>
							<IconButton
								aria-label="Edit queued message"
								onClick={() => {
									hold();
									edit(item.id);
									setValue(item.text);
								}}
							>
								<Pencil />
							</IconButton>
							<IconButton
								aria-label="Remove queued message"
								onClick={() => update(items.filter((q) => q.id !== item.id))}
							>
								<X />
							</IconButton>
						</>
					)}
				</div>
			))}
		</section>
	);
}
