import { formatError } from '@lib/errors';
import { invoke } from '@lib/tauri';
import type { ChatApproval, ChatMode, ChatProvider } from '@locus/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
	DialogFooter,
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
} from '@locus/ui';
import { ListChecks, Sparkles, ShieldQuestion, ShieldAlert } from 'lucide-react';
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
	const full = mode === 'full';
	const [confirming, setConfirming] = useState(false);
	const Icon = full ? ShieldAlert : edit ? Sparkles : ListChecks;
	const fullHint =
		'Codex can run commands, access files outside this project and use the network without sandbox prompts.';
	return (
		<>
			<Select
				value={mode}
				disabled={disabled}
				onValueChange={(v) => {
					if (v === 'full') setConfirming(true);
					else onChange(v === 'auto' ? 'auto' : 'plan');
				}}
			>
				<SelectTrigger
					className={`h-7 w-auto gap-1.5 border-none bg-transparent px-2 text-xs shadow-none ${full ? 'text-destructive' : edit ? 'text-foreground' : 'text-muted-foreground'}`}
					title={
						full
							? fullHint
							: edit
								? editHint[provider]
								: 'Propose a plan without making changes. Locus declines tool approvals. Local agent rules still apply.'
					}
					aria-label="Chat mode"
					data-testid="chat-mode"
				>
					<Icon size={13} aria-hidden="true" />
					{full ? 'Full Access' : edit ? 'Auto' : 'Plan'}
				</SelectTrigger>
				<SelectContent className="w-72">
					<SelectItem value="plan" data-testid="chat-mode-plan">
						<span className="block font-medium">Plan</span>
						<span className="block whitespace-normal text-muted-foreground text-xs">
							Propose a plan without making changes. Locus declines tool approvals. Local agent
							rules still apply.
						</span>
					</SelectItem>
					<SelectItem value="auto" data-testid="chat-mode-auto">
						<span className="block font-medium">Auto</span>
						<span className="block whitespace-normal text-muted-foreground text-xs">
							{editHint[provider]}
						</span>
					</SelectItem>
					{provider === 'codex' && (
						<SelectItem value="full" data-testid="chat-mode-full">
							<span className="block font-medium text-destructive">Full Access</span>
							<span className="block whitespace-normal text-muted-foreground text-xs">
								{fullHint}
							</span>
						</SelectItem>
					)}
				</SelectContent>
			</Select>
			<Dialog open={confirming && provider === 'codex'} onOpenChange={setConfirming}>
				<DialogContent>
					<DialogTitle>Enable Full Access for Codex?</DialogTitle>
					<DialogDescription>
						{fullHint} This includes deleting files and sharing data. Changes outside this project
						cannot be undone by Locus. Access ends when you change agent or checkout, close this
						chat or restart Locus.
					</DialogDescription>
					<DialogFooter>
						<Button variant="outline" onClick={() => setConfirming(false)}>
							Cancel
						</Button>
						<Button
							variant="destructive"
							disabled={disabled}
							onClick={() => {
								setConfirming(false);
								onChange('full');
							}}
						>
							Enable Full Access
						</Button>
					</DialogFooter>
				</DialogContent>
			</Dialog>
		</>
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
