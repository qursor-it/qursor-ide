import { Button } from '@factorai/ui';
import { useNavigate } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { CornerUpRight } from 'lucide-react';
import { agentName } from '@lib/agents';
import { queryKeys } from '@lib/queryKeys';
import { cmd } from '@lib/tauri';

/** Above a continued session (F53, ADR-0150): which agent's session it was
 *  handed over from, and the way back. Modelled on `DelegationOriginStrip`. */
export function HandoffOriginStrip({
	sessionId,
	projectId,
	sourceTitle,
}: {
	sessionId: string;
	projectId: string;
	sourceTitle: (sessionId: string) => string;
}) {
	const navigate = useNavigate();
	const { data: origin } = useQuery({
		queryKey: queryKeys.handoffOrigin(sessionId),
		queryFn: () => cmd.handoffOrigin(sessionId),
		// Written once, when the session is made; it never changes after.
		staleTime: Number.POSITIVE_INFINITY,
	});
	if (!origin) return null;
	return (
		<div
			data-testid="handoff-origin-strip"
			className="flex h-9 shrink-0 items-center gap-2 border-b border-border bg-card px-4 text-xs"
		>
			<span className="flex shrink-0 items-center gap-1 rounded-sm bg-secondary px-1.5 py-0.5 text-secondary-foreground">
				<CornerUpRight className="size-3" />
				Continued from {agentName(origin.fromAgent)}
			</span>
			<span className="flex-1" />
			<Button
				variant="outline"
				size="sm"
				className="h-6 max-w-64 shrink-0"
				onClick={() =>
					void navigate({
						to: '/projects/$projectId/sessions/$sessionId',
						params: { projectId, sessionId: origin.fromSessionId },
					})
				}
			>
				<span className="truncate">Back to {sourceTitle(origin.fromSessionId)}</span>
			</Button>
		</div>
	);
}
