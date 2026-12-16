import { useEffect, useState } from 'react';
import { ChevronRight, LoaderCircle } from 'lucide-react';

export type Activity = {
	start: number;
	last: number;
	steps: { id: number; label: string; at: number }[];
};
export function recordActivity(
	previous: Activity | null,
	label: string,
	now = Date.now(),
): Activity {
	const steps = previous?.steps ?? [];
	return {
		start: previous?.start ?? now,
		last: now,
		steps:
			steps.at(-1)?.label === label
				? steps
				: [...steps.slice(-7), { id: (steps.at(-1)?.id ?? 0) + 1, label, at: now }],
	};
}
function elapsed(ms: number) {
	const secs = Math.max(0, Math.floor(ms / 1000));
	return `${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')}`;
}
export function TurnActivity({
	activity,
	provider,
	waiting,
}: {
	activity: Activity;
	provider: string;
	waiting: boolean;
}) {
	const [now, tick] = useState(Date.now);
	useEffect(() => {
		const timer = setInterval(() => tick(Date.now()), 1000);
		return () => clearInterval(timer);
	}, []);
	const idle = Math.floor((now - activity.last) / 1000);
	const silent = !waiting && idle >= 15;
	return (
		<details
			data-testid="turn-activity"
			className="group my-1 font-mono text-muted-foreground text-xs"
		>
			<summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-2 gap-y-1 py-1 hover:text-foreground">
				<LoaderCircle className="size-3.5 motion-safe:animate-spin" />
				<span className="font-medium text-foreground">{provider}</span>
				<span role="status">{waiting ? 'Waiting for approval' : activity.steps.at(-1)?.label}</span>
				<span className="tabular-nums">{elapsed(now - activity.start)}</span>
				<ChevronRight className="size-3 shrink-0 group-open:rotate-90" />
				{silent && (
					<span className="text-usage-warn">
						No update for {idle}s · stopping in {Math.max(0, 90 - idle)}s
					</span>
				)}
				<span className="ml-auto">Esc to stop</span>
			</summary>
			<ol className="ml-1.5 max-h-32 overflow-auto border-l border-border py-1 pl-4">
				{activity.steps.map((step) => (
					<li className="flex gap-3 leading-5" key={step.id}>
						<span className="tabular-nums">{elapsed(step.at - activity.start)}</span>
						{step.label}
					</li>
				))}
			</ol>
		</details>
	);
}
