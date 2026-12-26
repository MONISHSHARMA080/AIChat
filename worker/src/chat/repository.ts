import { Context, Effect, Layer, Option, Schema } from "effect";
import { FILE_COLUMNS, prepareInsertFileStatement, type FileRow } from "../files/storage.ts";
import { D1 } from "../platform/d1.ts";
import type { InternalError } from "../platform/errors.ts";

const CHAT_COLUMNS =
	"id, userId, title, modelId, createdAt, updatedAt, lastMessageText, lastMessageAt";

const UPSERT_CHAT_SQL = `INSERT INTO chats (${CHAT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET modelId = excluded.modelId, lastMessageText = excluded.lastMessageText, lastMessageAt = excluded.lastMessageAt, updatedAt = excluded.updatedAt WHERE chats.userId = excluded.userId`;
const ATTACH_FILE_SQL =
	"UPDATE files SET chatId = ? WHERE id = ? AND userId = ? AND chatId IS NULL";

export const chatIdSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.makeFilter((value) => !value.includes(":"), {
		title: "chatId",
		description: "chat id must not contain ':'",
	}),
);

export const chatCursorSchema = Schema.Struct({
	updatedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	id: Schema.Trim.check(Schema.isMinLength(1)),
});

export type ChatListCursor = (typeof chatCursorSchema)["Type"];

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

function makeListChats(d1: D1["Service"]) {
	return Effect.fn("ChatRepository.listChats")(function* (
		userId: string,
		limit: number,
		cursor: Option.Option<ChatListCursor>,
	) {
		const queryLimit = limit + 1;
		const result = yield* d1.run("listChats", (db) => {
			const statement = Option.match(cursor, {
				onNone: () =>
					db
						.prepare(
							`SELECT ${CHAT_COLUMNS} FROM chats
         WHERE userId = ?
         ORDER BY updatedAt DESC, id DESC
         LIMIT ?`,
						)
						.bind(userId, queryLimit),
				onSome: (value) =>
					db
						.prepare(
							`SELECT ${CHAT_COLUMNS} FROM chats
         WHERE userId = ? AND (updatedAt < ? OR (updatedAt = ? AND id < ?))
         ORDER BY updatedAt DESC, id DESC
         LIMIT ?`,
						)
						.bind(userId, value.updatedAt, value.updatedAt, value.id, queryLimit),
			});
			return statement.all<ChatRow>();
		});
		const rows = result.results;
		const hasMore = rows.length > limit;
		const chats = hasMore ? rows.slice(0, limit) : rows;
		const lastChat = hasMore ? chats[chats.length - 1] : undefined;
		return {
			chats,
			nextCursor: lastChat ? { updatedAt: lastChat.updatedAt, id: lastChat.id } : null,
		};
	});
}

function makeGetChatFilesMetadata(d1: D1["Service"]) {
	return Effect.fn("ChatRepository.getChatFilesMetadata")(function* (
		userId: string,
		chatId: string,
		pendingFileIds: readonly string[] = [],
	) {
		if (pendingFileIds.length === 0) {
			const result = yield* d1.run("getChatFilesMetadata", (db) =>
				db
					.prepare(
						`SELECT ${FILE_COLUMNS} FROM files WHERE chatId = ? AND userId = ? ORDER BY createdAt DESC`,
					)
					.bind(chatId, userId)
					.all<FileRow>(),
			);
			return result.results;
		}
		const placeholders = pendingFileIds.map(() => "?").join(", ");
		const result = yield* d1.run("getChatFilesMetadata", (db) =>
			db
				.prepare(
					`SELECT ${FILE_COLUMNS} FROM files WHERE userId = ? AND (chatId = ? OR (chatId IS NULL AND id IN (${placeholders}))) ORDER BY createdAt DESC`,
				)
				.bind(userId, chatId, ...pendingFileIds)
				.all<FileRow>(),
		);
		return result.results;
	});
}

function makeSaveChatTurn(d1: D1["Service"]) {
	return Effect.fn("ChatRepository.saveChatTurn")(function* (input: SaveChatTurnInput) {
		yield* d1.run("saveChatTurn", (db) => {
			const statements: D1PreparedStatement[] = [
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
				statements.push(prepareInsertFileStatement(db, file));
			}
			return db.batch(statements);
		});
	});
}

export class ChatRepository extends Context.Service<
	ChatRepository,
	{
		readonly getChatById: (
			userId: string,
			chatId: string,
		) => Effect.Effect<Option.Option<ChatRow>, InternalError>;
		readonly listChats: (
			userId: string,
			limit: number,
			cursor: Option.Option<ChatListCursor>,
		) => Effect.Effect<{ chats: ChatRow[]; nextCursor: ChatListCursor | null }, InternalError>;
		readonly getChatFileById: (
			userId: string,
			chatId: string,
			fileId: string,
		) => Effect.Effect<Option.Option<FileRow>, InternalError>;
		readonly getChatFilesMetadata: (
			userId: string,
			chatId: string,
			pendingFileIds?: readonly string[],
		) => Effect.Effect<FileRow[], InternalError>;
		readonly saveChatTurn: (input: SaveChatTurnInput) => Effect.Effect<void, InternalError>;
	}
>()("aichat/chat/ChatRepository") {
	static readonly layer = Layer.effect(
		ChatRepository,
		Effect.gen(function* () {
			const d1 = yield* D1;

			const getChatById = Effect.fn("ChatRepository.getChatById")(function* (
				userId: string,
				chatId: string,
			) {
				const row = yield* d1.run("getChatById", (db) =>
					db
						.prepare(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ? AND userId = ? LIMIT 1`)
						.bind(chatId, userId)
						.first<ChatRow>(),
				);
				return Option.fromNullishOr(row);
			});

			const getChatFileById = Effect.fn("ChatRepository.getChatFileById")(function* (
				userId: string,
				chatId: string,
				fileId: string,
			) {
				const row = yield* d1.run("getChatFileById", (db) =>
					db
						.prepare(
							`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? AND (chatId = ? OR chatId IS NULL) LIMIT 1`,
						)
						.bind(fileId, userId, chatId)
						.first<FileRow>(),
				);
				return Option.fromNullishOr(row);
			});

			return ChatRepository.of({
				getChatById,
				listChats: makeListChats(d1),
				getChatFileById,
				getChatFilesMetadata: makeGetChatFilesMetadata(d1),
				saveChatTurn: makeSaveChatTurn(d1),
			});
		}),
	);
}
