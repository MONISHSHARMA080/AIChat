export interface ModelPricing {
	input: number;
	output: number;
}

export interface ChatRow {
	id: string;
	userId: string;
	title: string;
	modelId: string;
	createdAt: number;
	updatedAt: number;
	lastMessageText: string | null;
	lastMessageAt: number | null;
}

export interface FileRow {
	id: string;
	chatId: string | null;
	userId: string;
	name: string;
	mimeType: string;
	size: number;
	r2Key: string;
	createdAt: number;
}

export interface ChatListCursor {
	updatedAt: number;
	id: string;
}
