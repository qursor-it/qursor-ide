import { useMinuteClock } from '@hooks/useMinuteClock';
import {
	formatCountdown,
	formatPercent,
	formatTokens,
	isStale,
	levelOf,
	windowAt,
} from '@lib/usage';
import type { ChatProvider, ChatUsage } from '@locus/types';
import { useUsageStore } from '@store/usageStore';

function Ring({ percent }: { percent: number | null }) {
	const thresholds = useUsageStore((s) => s.thresholds);
	const level = levelOf(percent ?? 0, thresholds);
	return (
		<svg aria-hidden className="size-4 shrink-0 -rotate-90" viewBox="0 0 20 20">
			<circle
				cx="10"
				cy="10"
				r="8"
				fill="none"
				stroke="currentColor"
				strokeWidth="2.5"
				opacity=".22"
			/>
			{percent !== null && percent > 0 && (
				<circle
					cx="10"
					cy="10"
					r="8"
					fill="none"
					stroke="currentColor"
					strokeWidth="2.5"
					strokeLinecap="round"
					pathLength="100"
					strokeDasharray={`${Math.min(percent, 100)} 100`}
					className={
						level === 'critical'
							? 'text-destructive'
							: level === 'warn'
								? 'text-usage-warn'
								: 'text-foreground'
					}
				/>
			)}
		</svg>
	);
}

export function ContextMeter({ usage }: { usage?: ChatUsage }) {
	const percent = usage?.limit ? (usage.used / usage.limit) * 100 : null;
	const label = usage
		? `Last reported context · ${formatTokens(usage.used)}${usage.limit ? ` / ${formatTokens(usage.limit)}` : ''} tokens`
		: 'Context usage unavailable';
	return (
		<span
			aria-label={label}
			title={label}
			className="inline-flex h-8 shrink-0 items-center gap-1.5 text-muted-foreground text-xs tabular-nums"
		>
			<Ring percent={percent} />
			{percent !== null ? formatPercent(percent) : usage ? formatTokens(usage.used) : '—'}
		</span>
	);
}

export function PlanMeters({
	provider,
	profileId,
}: {
	provider: ChatProvider;
	profileId?: string | null;
}) {
	const now = useMinuteClock();
	const usage = useUsageStore((s) =>
		s.usage.find(
			(item) =>
				item.agent === provider && (profileId ? item.profileId === profileId : item.isDefault),
		),
	);
	if (!usage) return null;
	const stale = isStale(usage.updatedAt, now);
	return (
		<div
			className="flex items-center gap-3 text-muted-foreground text-xs tabular-nums"
			aria-label="Plan usage"
		>
			{(
				[
					['5h', usage.fiveHour],
					['7d', usage.weekly],
				] as const
			).map(([label, raw]) => {
				const period = windowAt(raw, now);
				if (!period) return null;
				const reset = period.resetsAt
					? ` · Resets in ${formatCountdown(period.resetsAt, now)}`
					: '';
				return (
					<span
						key={label}
						className={`inline-flex items-center gap-1 ${stale ? 'opacity-60' : ''}`}
						title={`${usage.profileName} · ${label} used${reset}${stale ? ' · Stale' : ''}`}
					>
						<Ring percent={period.usedPercent} />
						{label} {formatPercent(period.usedPercent)}
					</span>
				);
			})}
		</div>
	);
}
