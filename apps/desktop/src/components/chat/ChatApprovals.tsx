import { formatError } from '@lib/errors';
import { invoke } from '@lib/tauri';
import type { ChatApproval, ChatMode, ChatProvider } from '@locus/types';
import { Button, Select, SelectContent, SelectItem, SelectTrigger } from '@locus/ui';
import { ListChecks, Sparkles, ShieldQuestion } from 'lucide-react';
import { useState } from 'react';

const editHint: Record<ChatProvider, string> = {
	codex: 'Codex can write in the workspace without prompting. It asks for extra access.',
	claude: 'Claude Code can request individual edits to files in the workspace.',
	opencode: 'OpenCode can request actions in this project. Local permission rules apply.',
	antigravity: 'Antigravity can use tools allowed by its local rules without prompting.',
};

export function ChatModePicker({
	mode,
	provider,
	disabled,
	onChange,
}: {
	mode: ChatMode;
	provider: ChatProvider;
	disabled: boolean;
	onChange: (mode: ChatMode) => void;
}) {
	const edit = mode === 'auto';
	const Icon = edit ? Sparkles : ListChecks;
	return (
		<Select
			value={mode}
			disabled={disabled}
			onValueChange={(v) => onChange(v === 'auto' ? 'auto' : 'plan')}
		>
			<SelectTrigger
				className={`h-7 w-auto gap-1.5 border-none bg-transparent px-2 text-xs shadow-none ${edit ? 'text-foreground' : 'text-muted-foreground'}`}
				title={
					edit
						? editHint[provider]
						: 'Propose a plan without making changes. Locus declines tool approvals. Local agent rules still apply.'
				}
				aria-label="Chat mode"
				data-testid="chat-mode"
			>
				<Icon size={13} aria-hidden="true" />
				{edit ? 'Auto' : 'Plan'}
			</SelectTrigger>
			<SelectContent className="w-72">
				<SelectItem value="plan" data-testid="chat-mode-plan">
					<span className="block font-medium">Plan</span>
					<span className="block whitespace-normal text-muted-foreground text-xs">
						Propose a plan without making changes. Locus declines tool approvals. Local agent rules
						still apply.
					</span>
				</SelectItem>
				<SelectItem value="auto" data-testid="chat-mode-auto">
					<span className="block font-medium">Auto</span>
					<span className="block whitespace-normal text-muted-foreground text-xs">
						{editHint[provider]}
					</span>
				</SelectItem>
			</SelectContent>
		</Select>
	);
}

type Props = { approval: ChatApproval; onResolved: (id: string) => void };
export function ChatApprovals(props: Props) {
	return <ApprovalCard key={props.approval.approvalId} {...props} />;
}

function ApprovalCard({ approval, onResolved }: Props) {
	const [pending, setPending] = useState(false);
	const [error, setError] = useState<string | null>(null);
	async function resolve(allow: boolean) {
		if (pending) return;
		setPending(true);
		try {
			await invoke('chat_permission', {
				requestId: approval.requestId,
				approvalId: approval.approvalId,
				allow,
			});
			onResolved(approval.approvalId);
		} catch (e) {
			setError(formatError(e));
			setPending(false);
		}
	}
	return (
		<section
			className="mb-2 rounded-xl border border-usage-warn/40 bg-usage-warn/5 p-3"
			aria-label="Pending approval"
			data-testid="chat-approval"
		>
			<div role="status" className="flex items-center gap-2 font-medium text-sm">
				<ShieldQuestion size={16} aria-hidden="true" className="text-usage-warn" />
				{approval.title}
			</div>
			<pre
				className="my-2 max-h-36 overflow-auto whitespace-pre-wrap break-all rounded-lg bg-background p-2 text-xs"
				dir="ltr"
			>
				{approval.detail}
			</pre>
			{error && (
				<p role="alert" className="mb-2 text-destructive text-xs">
					{error}
				</p>
			)}
			<div className="flex justify-end gap-2">
				<Button
					size="sm"
					variant="outline"
					disabled={pending}
					onClick={() => void resolve(false)}
					data-testid="chat-deny"
				>
					Deny
				</Button>
				<Button
					size="sm"
					disabled={pending}
					onClick={() => void resolve(true)}
					data-testid="chat-allow"
				>
					Allow once
				</Button>
			</div>
		</section>
	);
}
