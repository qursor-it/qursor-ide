import { useSettingsModal } from '@hooks/useSettingsModal';
import { Button, IconButton } from '@locus/ui';
import { useMutation } from '@tanstack/react-query';
import { useEffect } from 'react';
import { RefreshCw } from 'lucide-react';
import { cmd } from '@lib/tauri';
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
	if (usage?.used === undefined) return null;
	const percent = usage.limit ? (usage.used / usage.limit) * 100 : null;
	const label = `Last reported usage · ${formatTokens(usage.used)}${usage.limit ? ` / ${formatTokens(usage.limit)}` : ''} tokens`;
	return (
		<span
			aria-label={label}
			title={label}
			className="inline-flex h-8 shrink-0 items-center gap-1.5 text-muted-foreground text-xs tabular-nums"
		>
			<span className="hidden lg:inline">Context</span>
			<Ring percent={percent} />
			{percent !== null ? formatPercent(percent) : formatTokens(usage.used)}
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
	const settings = useSettingsModal();
	const refresh = useMutation({ mutationFn: cmd.refreshUsage });
	const { reset, isSuccess, isError } = refresh;
	useEffect(() => {
		if (!isSuccess && !isError) return;
		const timer = window.setTimeout(reset, 3000);
		return () => window.clearTimeout(timer);
	}, [isSuccess, isError, reset]);
	const fiveHour = windowAt(usage?.fiveHour ?? null, now, provider);
	const weekly = windowAt(usage?.weekly ?? null, now, provider);
	const stale = usage && isStale(usage.updatedAt, now);
	return (
		<div
			className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs tabular-nums"
			aria-label="Plan usage"
		>
			{!usage || (!fiveHour && !weekly) ? (
				<Button
					size="sm"
					variant="ghost"
					className="h-6 px-1 text-xs"
					title="No plan data for this profile. Open Usage settings."
					onClick={() => settings.open('usage')}
				>
					Limits unavailable · Settings
				</Button>
			) : (
				<>
					<span>{stale ? 'Plan used (stale)' : 'Plan used'}</span>
					{(
						[
							['5h', fiveHour],
							['7d', weekly],
						] as const
					).map(([label, period]) => {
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
				</>
			)}
			{(isSuccess || isError) && (
				<span role="status">
					{isError ? 'Refresh failed' : refresh.data ? 'Refresh requested' : 'Recently requested'}
				</span>
			)}
			<IconButton
				aria-label="Refresh plan limits"
				title="Refresh plan limits"
				disabled={refresh.isPending}
				onClick={() => refresh.mutate()}
			>
				<RefreshCw className="size-3.5" />
			</IconButton>
		</div>
	);
}
