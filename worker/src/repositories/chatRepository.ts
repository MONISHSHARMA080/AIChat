import type { ChatListCursor, ChatRow, FileRow } from "../types/chat.ts";

const CHAT_COLUMNS =
	"id, userId, title, modelId, createdAt, updatedAt, lastMessageText, lastMessageAt";
const FILE_COLUMNS = "id, chatId, userId, name, mimeType, size, r2Key, createdAt";

const ENSURE_USER_SQL =
	"INSERT OR IGNORE INTO users (uid, provider, email_verified, is_anonymous, created_at, updated_at, last_seen_at) VALUES (?, 'unknown', 0, 0, ?, ?, ?)";
const UPSERT_CHAT_SQL = `INSERT INTO chats (${CHAT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET modelId = excluded.modelId, lastMessageText = excluded.lastMessageText, lastMessageAt = excluded.lastMessageAt, updatedAt = excluded.updatedAt WHERE chats.userId = excluded.userId`;
const INSERT_FILE_SQL = `INSERT INTO files (${FILE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const UPSERT_CHAT_FILE_SQL = `INSERT INTO files (${FILE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET chatId = excluded.chatId WHERE files.userId = excluded.userId`;
const ATTACH_FILE_SQL =
	"UPDATE files SET chatId = ? WHERE id = ? AND userId = ? AND chatId IS NULL";
const DELETE_UNATTACHED_FILE_SQL = "DELETE FROM files WHERE id = ? AND userId = ? AND chatId IS NULL";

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

export async function insertFile(db: D1Database, file: FileRow): Promise<void> {
	const now = file.createdAt;
	await db.batch([
		db.prepare(ENSURE_USER_SQL).bind(file.userId, now, now, now),
		db
			.prepare(INSERT_FILE_SQL)
			.bind(
				file.id,
				file.chatId,
				file.userId,
				file.name,
				file.mimeType,
				file.size,
				file.r2Key,
				file.createdAt,
			),
	]);
}

export async function deleteUnattachedFiles(
	db: D1Database,
	userId: string,
	fileIds: readonly string[],
): Promise<void> {
	if (fileIds.length === 0) {
		return;
	}
	await db.batch(
		fileIds.map((fileId) => db.prepare(DELETE_UNATTACHED_FILE_SQL).bind(fileId, userId)),
	);
}

export async function getFileById(
	db: D1Database,
	userId: string,
	fileId: string,
): Promise<FileRow | null> {
	return db
		.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? LIMIT 1`)
		.bind(fileId, userId)
		.first<FileRow>();
}

export async function getChatFileById(
	db: D1Database,
	userId: string,
	chatId: string,
	fileId: string,
	pendingFileIds: readonly string[] = [],
): Promise<FileRow | null> {
	const sql = pendingFileIds.includes(fileId)
		? `SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? AND (chatId = ? OR chatId IS NULL) LIMIT 1`
		: `SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? AND chatId = ? LIMIT 1`;
	return db.prepare(sql).bind(fileId, userId, chatId).first<FileRow>();
}

export async function getChatFilesMetadata(
	db: D1Database,
	userId: string,
	chatId: string,
	pendingFileIds: readonly string[] = [],
): Promise<FileRow[]> {
	if (pendingFileIds.length === 0) {
		const result = await db
			.prepare(
				`SELECT ${FILE_COLUMNS} FROM files WHERE chatId = ? AND userId = ? ORDER BY createdAt DESC`,
			)
			.bind(chatId, userId)
			.all<FileRow>();
		return result.results;
	}

	const placeholders = pendingFileIds.map(() => "?").join(", ");
	const result = await db
		.prepare(
			`SELECT ${FILE_COLUMNS} FROM files WHERE userId = ? AND (chatId = ? OR (chatId IS NULL AND id IN (${placeholders}))) ORDER BY createdAt DESC`,
		)
		.bind(userId, chatId, ...pendingFileIds)
		.all<FileRow>();
	return result.results;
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
		attachedFileIds: readonly string[];
		generatedFiles: readonly FileRow[];
	},
): Promise<void> {
	const statements: D1PreparedStatement[] = [
		db.prepare(ENSURE_USER_SQL).bind(input.userId, input.at, input.at, input.at),
		db
			.prepare(UPSERT_CHAT_SQL)
			.bind(
				input.chatId,
				input.userId,
				input.title,
				input.modelId,
				input.at,
				input.at,
				input.preview,
				input.at,
			),
	];

	for (const fileId of input.attachedFileIds) {
		statements.push(db.prepare(ATTACH_FILE_SQL).bind(input.chatId, fileId, input.userId));
	}

	for (const file of input.generatedFiles) {
		statements.push(
			db
				.prepare(UPSERT_CHAT_FILE_SQL)
				.bind(
					file.id,
					input.chatId,
					file.userId,
					file.name,
					file.mimeType,
					file.size,
					file.r2Key,
					file.createdAt,
				),
		);
	}

	await db.batch(statements);
}
