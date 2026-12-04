import { Context, Effect, Layer, Option } from "effect";
import { WorkerEnv } from "../env.ts";
import { DatabaseError, NotFoundError } from "../errors.ts";
import type { ChatListCursor, ChatRow, FileRow } from "../types/chat.ts";

const CHAT_COLUMNS =
	"id, userId, title, modelId, createdAt, updatedAt, lastMessageText, lastMessageAt";
const FILE_COLUMNS = "id, chatId, userId, name, mimeType, size, r2Key, createdAt";

const UPSERT_CHAT_SQL = `INSERT INTO chats (${CHAT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET modelId = excluded.modelId, lastMessageText = excluded.lastMessageText, lastMessageAt = excluded.lastMessageAt, updatedAt = excluded.updatedAt WHERE chats.userId = excluded.userId`;
const INSERT_FILE_SQL = `INSERT INTO files (${FILE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const ATTACH_FILE_SQL =
	"UPDATE files SET chatId = ? WHERE id = ? AND userId = ? AND chatId IS NULL";

export interface SaveChatTurnInput {
	readonly userId: string;
	readonly chatId: string;
	readonly title: string;
	readonly modelId: string;
	readonly preview: string;
	readonly at: number;
	readonly attachedFileIds: readonly string[];
	readonly generatedFiles: readonly FileRow[];
}

function queryD1<T>(operation: () => Promise<T>, message: string): Effect.Effect<T, DatabaseError> {
	return Effect.tryPromise({
		try: operation,
		catch: (cause) => new DatabaseError({ message, cause }),
	});
}

function listChats(
	db: D1Database,
	userId: string,
	limit: number,
	cursor: ChatListCursor | null,
): Effect.Effect<{ chats: ChatRow[]; nextCursor: ChatListCursor | null }, DatabaseError> {
	return Effect.gen(function* () {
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

		const rows = (yield* queryD1(() => statement.all<ChatRow>(), "failed to list chats")).results;
		const hasMore = rows.length > limit;
		const chats = hasMore ? rows.slice(0, limit) : rows;
		const lastChat = hasMore ? chats[chats.length - 1] : undefined;

		return {
			chats,
			nextCursor: lastChat ? { updatedAt: lastChat.updatedAt, id: lastChat.id } : null,
		};
	});
}

function getChatFilesMetadata(
	db: D1Database,
	userId: string,
	chatId: string,
	pendingFileIds: readonly string[] = [],
): Effect.Effect<FileRow[], DatabaseError> {
	if (pendingFileIds.length === 0) {
		return Effect.map(
			queryD1(
				() =>
					db
						.prepare(
							`SELECT ${FILE_COLUMNS} FROM files WHERE chatId = ? AND userId = ? ORDER BY createdAt DESC`,
						)
						.bind(chatId, userId)
						.all<FileRow>(),
				"failed to list chat files",
			),
			(result) => result.results,
		);
	}

	const placeholders = pendingFileIds.map(() => "?").join(", ");
	return Effect.map(
		queryD1(
			() =>
				db
					.prepare(
						`SELECT ${FILE_COLUMNS} FROM files WHERE userId = ? AND (chatId = ? OR (chatId IS NULL AND id IN (${placeholders}))) ORDER BY createdAt DESC`,
					)
					.bind(userId, chatId, ...pendingFileIds)
					.all<FileRow>(),
			"failed to list chat files",
		),
		(result) => result.results,
	);
}

function saveChatTurn(
	db: D1Database,
	input: SaveChatTurnInput,
): Effect.Effect<void, DatabaseError> {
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
		statements.push(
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
		);
	}

	return Effect.asVoid(queryD1(() => db.batch(statements), "failed to save chat turn"));
}

export class ChatRepository extends Context.Service<
	ChatRepository,
	{
		readonly requireChatById: (
			userId: string,
			chatId: string,
		) => Effect.Effect<ChatRow, NotFoundError | DatabaseError>;
		readonly listChats: (
			userId: string,
			limit: number,
			cursor: ChatListCursor | null,
		) => Effect.Effect<{ chats: ChatRow[]; nextCursor: ChatListCursor | null }, DatabaseError>;
		readonly insertFile: (file: FileRow) => Effect.Effect<void, DatabaseError>;
		readonly requireFileById: (
			userId: string,
			fileId: string,
		) => Effect.Effect<FileRow, NotFoundError | DatabaseError>;
		readonly getChatFileById: (
			userId: string,
			chatId: string,
			fileId: string,
		) => Effect.Effect<Option.Option<FileRow>, DatabaseError>;
		readonly getChatFilesMetadata: (
			userId: string,
			chatId: string,
			pendingFileIds?: readonly string[],
		) => Effect.Effect<FileRow[], DatabaseError>;
		readonly saveChatTurn: (input: SaveChatTurnInput) => Effect.Effect<void, DatabaseError>;
	}
>()("ChatRepository") {
	static readonly layer = Layer.effect(
		ChatRepository,
		Effect.gen(function* () {
			const { DB: db } = yield* WorkerEnv;

			return {
				requireChatById: Effect.fn("ChatRepository.requireChatById")(function* (userId, chatId) {
					const row = yield* queryD1(
						() =>
							db
								.prepare(`SELECT ${CHAT_COLUMNS} FROM chats WHERE id = ? AND userId = ? LIMIT 1`)
								.bind(chatId, userId)
								.first<ChatRow>(),
						"failed to load chat",
					);
					if (!row) {
						return yield* new NotFoundError({ message: "chat not found" });
					}
					return row;
				}),
				listChats: (userId, limit, cursor) => listChats(db, userId, limit, cursor),
				insertFile: (file) =>
					Effect.asVoid(
						queryD1(
							() =>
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
									)
									.run(),
							"failed to insert file",
						),
					),
				requireFileById: Effect.fn("ChatRepository.requireFileById")(function* (userId, fileId) {
					const row = yield* queryD1(
						() =>
							db
								.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? LIMIT 1`)
								.bind(fileId, userId)
								.first<FileRow>(),
						"failed to load file",
					);
					if (!row) {
						return yield* new NotFoundError({ message: "file not found" });
					}
					return row;
				}),
				getChatFileById: (userId, chatId, fileId) =>
					Effect.map(
						queryD1(
							() =>
								db
									.prepare(
										`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? AND (chatId = ? OR chatId IS NULL) LIMIT 1`,
									)
									.bind(fileId, userId, chatId)
									.first<FileRow>(),
							"failed to load chat file",
						),
						Option.fromNullishOr,
					),
				getChatFilesMetadata: (userId, chatId, pendingFileIds) =>
					getChatFilesMetadata(db, userId, chatId, pendingFileIds),
				saveChatTurn: (input) => saveChatTurn(db, input),
			};
		}),
	);
}
