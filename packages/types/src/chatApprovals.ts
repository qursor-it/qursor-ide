export type ChatMode = 'auto' | 'plan';

export type ChatApproval = {
	requestId: string;
	approvalId: string;
	title: string;
	detail: string;
};
