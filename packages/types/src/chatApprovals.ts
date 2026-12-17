export type ChatMode = 'auto' | 'plan' | 'full';

export type ChatApproval = {
	requestId: string;
	approvalId: string;
	title: string;
	detail: string;
};
