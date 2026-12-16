export type ChatMode = 'ask' | 'edit';

export type ChatApproval = {
	requestId: string;
	approvalId: string;
	title: string;
	detail: string;
};
