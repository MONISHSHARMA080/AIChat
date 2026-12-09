import { Context, Effect, Layer } from "effect";
import { CloudflareEnv } from "../env.ts";
import { InternalError } from "../errors.ts";
import { logEvent } from "../logger.ts";
import type { ChatListCursor, ChatRow, FileRow } from "../types/chat.ts";

const CHAT_COLUMNS =
	"id, userId, title, modelId, createdAt, updatedAt, lastMessageText, lastMessageAt";
const FILE_COLUMNS = "id, chatId, userId, name, mimeType, size, r2Key, createdAt";

const UPSERT_CHAT_SQL = `INSERT INTO chats (${CHAT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET modelId = excluded.modelId, lastMessageText = excluded.lastMessageText, lastMessageAt = excluded.lastMessageAt, updatedAt = excluded.updatedAt WHERE chats.userId = excluded.userId`;
const INSERT_FILE_SQL = `INSERT INTO files (${FILE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const ATTACH_FILE_SQL =
	"UPDATE files SET chatId = ? WHERE id = ? AND userId = ? AND chatId IS NULL";

export interface SaveChatTurnInput {
	userId: string;
	chatId: string;
	title: string;
	modelId: string;
	preview: string;
	at: number;
	attachedFileIds: readonly string[];
	generatedFiles: readonly FileRow[];
}

function queryD1<T>(operation: string, run: () => Promise<T>): Effect.Effect<T, InternalError> {
	return Effect.tryPromise({
		try: run,
		catch: (error) => {
			logEvent("error", "d1_query_failed", {
				operation,
				error: error instanceof Error ? error.message : String(error),
			});
			return new InternalError({ message: "database operation failed" });
		},
	});
}

export class ChatRepository extends Context.Service<
	ChatRepository,
	{
		readonly getChatById: (
			userId: string,
			chatId: string,
		) => Effect.Effect<ChatRow | null, InternalError>;
		readonly listChats: (
			userId: string,
			limit: number,
			cursor: ChatListCursor | null,
		) => Effect.Effect<{ chats: ChatRow[]; nextCursor: ChatListCursor | null }, InternalError>;
		readonly insertFile: (file: FileRow) => Effect.Effect<void, InternalError>;
		readonly getFileById: (
			userId: string,
			fileId: string,
		) => Effect.Effect<FileRow | null, InternalError>;
		readonly getChatFileById: (
			userId: string,
			chatId: string,
			fileId: string,
		) => Effect.Effect<FileRow | null, InternalError>;
		readonly getChatFilesMetadata: (
			userId: string,
			chatId: string,
			pendingFileIds?: readonly string[],
		) => Effect.Effect<FileRow[], InternalError>;
		readonly saveChatTurn: (input: SaveChatTurnInput) => Effect.Effect<void, InternalError>;
	}
>()("aichat/ChatRepository") {}

export const ChatRepositoryLive = Layer.succeed(ChatRepository, {
	getChatById: Effect.fn("ChatRepository.getChatById")(function* (userId: string, chatId: string) {
		const env = yield* CloudflareEnv;
		return yield* queryD1("getChatById", () =>
			env.DB.prepare(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ? AND userId = ? LIMIT 1`)
				.bind(chatId, userId)
				.first<ChatRow>(),
		);
	}),

	listChats: Effect.fn("ChatRepository.listChats")(function* (
		userId: string,
		limit: number,
		cursor: ChatListCursor | null,
	) {
		const env = yield* CloudflareEnv;
		const queryLimit = limit + 1;
		const statement = cursor
			? env.DB.prepare(
					`SELECT ${CHAT_COLUMNS} FROM chats
           WHERE userId = ? AND (updatedAt < ? OR (updatedAt = ? AND id < ?))
           ORDER BY updatedAt DESC, id DESC
           LIMIT ?`,
				).bind(userId, cursor.updatedAt, cursor.updatedAt, cursor.id, queryLimit)
			: env.DB.prepare(
					`SELECT ${CHAT_COLUMNS} FROM chats
           WHERE userId = ?
           ORDER BY updatedAt DESC, id DESC
           LIMIT ?`,
				).bind(userId, queryLimit);

		const result = yield* queryD1("listChats", () => statement.all<ChatRow>());
		const rows = result.results;
		const hasMore = rows.length > limit;
		const chats = hasMore ? rows.slice(0, limit) : rows;
		const lastChat = hasMore ? chats[chats.length - 1] : undefined;

		return {
			chats,
			nextCursor: lastChat ? { updatedAt: lastChat.updatedAt, id: lastChat.id } : null,
		};
	}),

	insertFile: Effect.fn("ChatRepository.insertFile")(function* (file: FileRow) {
		const env = yield* CloudflareEnv;
		yield* queryD1("insertFile", () =>
			env.DB.prepare(INSERT_FILE_SQL)
				.bind(
					file.id,
					file.chatId,
					file.userId,
					file.name,
					file.mimeType,
					file.size,
					file.r2Key,
					file.createdAt,
				)
				.run(),
		);
	}),

	getFileById: Effect.fn("ChatRepository.getFileById")(function* (userId: string, fileId: string) {
		const env = yield* CloudflareEnv;
		return yield* queryD1("getFileById", () =>
			env.DB.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? LIMIT 1`)
				.bind(fileId, userId)
				.first<FileRow>(),
		);
	}),

	getChatFileById: Effect.fn("ChatRepository.getChatFileById")(function* (
		userId: string,
		chatId: string,
		fileId: string,
	) {
		const env = yield* CloudflareEnv;
		return yield* queryD1("getChatFileById", () =>
			env.DB.prepare(
				`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? AND (chatId = ? OR chatId IS NULL) LIMIT 1`,
			)
				.bind(fileId, userId, chatId)
				.first<FileRow>(),
		);
	}),

	getChatFilesMetadata: Effect.fn("ChatRepository.getChatFilesMetadata")(function* (
		userId: string,
		chatId: string,
		pendingFileIds: readonly string[] = [],
	) {
		const env = yield* CloudflareEnv;
		if (pendingFileIds.length === 0) {
			const result = yield* queryD1("getChatFilesMetadata", () =>
				env.DB.prepare(
					`SELECT ${FILE_COLUMNS} FROM files WHERE chatId = ? AND userId = ? ORDER BY createdAt DESC`,
				)
					.bind(chatId, userId)
					.all<FileRow>(),
			);
			return result.results;
		}
		const placeholders = pendingFileIds.map(() => "?").join(", ");
		const result = yield* queryD1("getChatFilesMetadata", () =>
			env.DB.prepare(
				`SELECT ${FILE_COLUMNS} FROM files WHERE userId = ? AND (chatId = ? OR (chatId IS NULL AND id IN (${placeholders}))) ORDER BY createdAt DESC`,
			)
				.bind(userId, chatId, ...pendingFileIds)
				.all<FileRow>(),
		);
		return result.results;
	}),

	saveChatTurn: Effect.fn("ChatRepository.saveChatTurn")(function* (input: SaveChatTurnInput) {
		const env = yield* CloudflareEnv;
		const statements: D1PreparedStatement[] = [
			env.DB.prepare(UPSERT_CHAT_SQL).bind(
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
			statements.push(env.DB.prepare(ATTACH_FILE_SQL).bind(input.chatId, fileId, input.userId));
		}
		for (const file of input.generatedFiles) {
			statements.push(
				env.DB.prepare(INSERT_FILE_SQL).bind(
					file.id,
					file.chatId,
					file.userId,
					file.name,
					file.mimeType,
					file.size,
					file.r2Key,
					file.createdAt,
				),
			);
		}
		yield* queryD1("saveChatTurn", () => env.DB.batch(statements));
	}),
});
