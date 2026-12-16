import { Button } from '@locus/ui';

interface TurnFailureProps {
	error: string;
	onRetry: () => void;
	onSwitch: () => void;
	disabled: boolean;
}

function recoveryHint(error: string) {
	if (/quota|usage[_ -]limit|insufficient[_ -]credits|credit balance|billing/i.test(error))
		return 'Check your remaining credits or wait for your quota to reset.';
	if (
		/\b401\b|unauthorized|authentication|log[ -]?in|sign[ -]?in|not signed in|token expired/i.test(
			error,
		)
	)
		return 'Sign in through the agent’s CLI before retrying.';
	if (/\b429\b|rate[_ -]?limit|too many requests/i.test(error))
		return 'Wait for the rate limit to reset or switch agents.';
	if (/stopped|interrupt|cancel|timed out|timeout/i.test(error))
		return 'Check for running tasks and partial changes before retrying.';
	return 'Review your draft before retrying or switching agents.';
}

export function TurnFailure({ error, onRetry, onSwitch, disabled }: TurnFailureProps) {
	return (
		<div className="mb-2 space-y-1 text-xs">
			<div role="alert">
				<p>{recoveryHint(error)}</p>
				<p className="max-h-24 overflow-auto whitespace-pre-wrap text-destructive [overflow-wrap:anywhere]">
					{error}
				</p>
			</div>
			<div className="flex flex-wrap gap-2">
				<Button type="button" variant="outline" size="sm" disabled={disabled} onClick={onRetry}>
					Retry
				</Button>
				<Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={onSwitch}>
					Switch agent
				</Button>
			</div>
		</div>
	);
}
