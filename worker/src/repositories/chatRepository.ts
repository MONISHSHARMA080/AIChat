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

export interface ChatListCursor {
	updatedAt: number;
	id: string;
}

const CHAT_COLUMNS =
	"id, userId, title, modelId, createdAt, updatedAt, lastMessageText, lastMessageAt";

export async function getChatById(
	db: D1Database,
	userId: string,
	chatId: string,
): Promise<ChatRow | null> {
	return db
		.prepare(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ? AND userId = ? LIMIT 1`)
		.bind(chatId, userId)
		.first<ChatRow>();
}

export async function listChats(
	db: D1Database,
	userId: string,
	limit: number,
	cursor: ChatListCursor | null,
): Promise<{ chats: ChatRow[]; nextCursor: ChatListCursor | null }> {
	const queryLimit = limit + 1;
	const statement = cursor
		? db
				.prepare(
					`SELECT ${CHAT_COLUMNS} FROM chats
           WHERE userId = ? AND (updatedAt < ? OR (updatedAt = ? AND id < ?))
           ORDER BY updatedAt DESC, id DESC
           LIMIT ?`,
				)
				.bind(userId, cursor.updatedAt, cursor.updatedAt, cursor.id, queryLimit)
		: db
				.prepare(
					`SELECT ${CHAT_COLUMNS} FROM chats
           WHERE userId = ?
           ORDER BY updatedAt DESC, id DESC
           LIMIT ?`,
				)
				.bind(userId, queryLimit);

	const rows = (await statement.all<ChatRow>()).results;
	const hasMore = rows.length > limit;
	const chats = hasMore ? rows.slice(0, limit) : rows;
	const lastChat = hasMore ? chats[chats.length - 1] : undefined;

	return {
		chats,
		nextCursor: lastChat ? { updatedAt: lastChat.updatedAt, id: lastChat.id } : null,
	};
}

export async function saveChatTurn(
	db: D1Database,
	input: {
		userId: string;
		chatId: string;
		title: string;
		modelId: string;
		preview: string;
		at: number;
	},
): Promise<void> {
	await db
		.prepare(
			`INSERT INTO chats (${CHAT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         modelId = excluded.modelId,
         lastMessageText = excluded.lastMessageText,
         lastMessageAt = excluded.lastMessageAt,
         updatedAt = excluded.updatedAt
       WHERE chats.userId = excluded.userId`,
		)
		.bind(
			input.chatId,
			input.userId,
			input.title,
			input.modelId,
			input.at,
			input.at,
			input.preview,
			input.at,
		)
		.run();
}
