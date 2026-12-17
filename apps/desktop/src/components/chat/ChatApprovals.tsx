import { formatError } from '@lib/errors';
import { cmd, invoke } from '@lib/tauri';
import type { ChatApproval } from '@locus/types';
import {
	Button,
	Dialog,
	DialogContent,
	DialogTitle,
	DialogDescription,
	DialogFooter,
	SettingRow,
	Switch,
} from '@locus/ui';
import { ShieldQuestion } from 'lucide-react';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { queryKeys } from '@lib/queryKeys';

export function useChatAutonomy() {
	return useQuery({ queryKey: queryKeys.chatAutonomy(), queryFn: cmd.getChatAutonomy });
}

export function ChatAccess({ settings = false }: { settings?: boolean }) {
	const client = useQueryClient();
	const access = useChatAutonomy();
	const [confirm, setConfirm] = useState(false);
	const save = useMutation({
		mutationFn: cmd.setChatAutonomy,
		onSuccess: (_, enabled) => {
			client.setQueryData(queryKeys.chatAutonomy(), enabled);
			setConfirm(false);
		},
	});
	const first = !settings && access.data === null;
	const error = save.error ?? access.error;
	const message = error && (
		<p role="alert" className="text-xs text-destructive">
			{formatError(error)}
		</p>
	);
	function cancel() {
		if (!save.isPending) {
			if (first) save.mutate(false);
			else setConfirm(false);
		}
	}
	return (
		<>
			{settings && (
				<SettingRow
					label="Extended chat access"
					description="Applies to all projects and saves immediately. Turn off to restore standard Auto for future messages."
				>
					<Switch
						aria-label="Extended chat access"
						checked={access.data === true}
						disabled={access.isPending || save.isPending}
						onCheckedChange={(on) => (on ? setConfirm(true) : save.mutate(false))}
					/>
				</SettingRow>
			)}
			{!first && !confirm && message}
			<Dialog
				open={first || confirm}
				onOpenChange={(open) => {
					if (!open) cancel();
				}}
			>
				<DialogContent>
					<DialogTitle>Enable extended access for all chats?</DialogTitle>
					<DialogDescription>
						Codex gets Full Access and can run commands, delete files and share data outside the
						project without asking. Claude, OpenCode and Antigravity can approve supported
						operations automatically.
					</DialogDescription>
					<p className="text-sm">
						Enabled MCP servers start automatically and can run code. Claude leaves Safe Mode to
						load them. Only enable servers you trust.
					</p>
					<p className="text-sm">
						This applies across projects and restarts. Change it in Settings → Agents. Use /plan to
						plan without extended access.
					</p>
					{message}
					<DialogFooter>
						<Button variant="outline" disabled={save.isPending} onClick={cancel}>
							{first ? 'Keep standard Auto' : 'Cancel'}
						</Button>
						<Button
							variant="destructive"
							disabled={save.isPending}
							onClick={() => save.mutate(true)}
						>
							Enable extended access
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
