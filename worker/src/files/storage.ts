import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";
import { Context, DateTime, Effect, Layer, Option, Predicate } from "effect";
import { D1 } from "../platform/d1.ts";
import { CloudflareEnv } from "../platform/env.ts";
import { errorMessage, InternalError, InvalidArgumentError } from "../platform/errors.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_USER_FILES = 200;
export const MAX_USER_STORAGE_BYTES = 100 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;
export const FILE_COLUMNS = "id, chatId, userId, name, mimeType, size, r2Key, createdAt";

const FILE_URL_PREFIX = "/files/";
const USER_STORAGE_USAGE_SQL =
	"SELECT COUNT(*) AS fileCount, COALESCE(SUM(size), 0) AS totalBytes FROM files WHERE userId = ? AND deletedAt IS NULL";
const INSERT_FILE_SQL = `INSERT INTO files (${FILE_COLUMNS}) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM files WHERE userId = ? AND deletedAt IS NULL) < ? AND (SELECT COALESCE(SUM(size), 0) FROM files WHERE userId = ? AND deletedAt IS NULL) + ? <= ?`;
const DELETE_FILE_SQL = "DELETE FROM files WHERE id = ? AND userId = ? AND deletedAt IS NULL";

const READABLE_TEXT_MEDIA_TYPES = new Set([
	"application/json",
	"application/xml",
	"application/xhtml+xml",
	"application/javascript",
	"application/typescript",
	"application/x-python",
	"application/yaml",
	"application/x-yaml",
	"application/toml",
	"application/sql",
	"application/x-sh",
	"application/csv",
	"image/svg+xml",
]);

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

export interface StoreFileInput {
	uid: string;
	name: string;
	mimeType: string;
	bytes: Uint8Array;
	fallbackMimeType?: string;
}

export function isReadableTextMediaType(mediaType: string): boolean {
	const normalized = mediaType.split(";")[0].trim().toLowerCase();
	return normalized.startsWith("text/") || READABLE_TEXT_MEDIA_TYPES.has(normalized);
}

export function fileUrlForId(fileId: string): string {
	return `${FILE_URL_PREFIX}${fileId}`;
}

export function extractFileIdFromUrl(url: string): string | null {
	if (!url.startsWith(FILE_URL_PREFIX)) {
		return null;
	}
	const fileId = url.slice(FILE_URL_PREFIX.length);
	if (!fileId || fileId.includes("/") || fileId.includes("?") || fileId.includes("#")) {
		return null;
	}
	return fileId;
}

function makeStoreFile(bucket: R2Bucket, d1: D1["Service"]) {
	return Effect.fn("FileStorage.storeFile")(function* (input: StoreFileInput) {
		const usage = yield* d1.run("getUserFileUsage", (db) =>
			db
				.prepare(USER_STORAGE_USAGE_SQL)
				.bind(input.uid)
				.first<{ fileCount: number; totalBytes: number }>(),
		);
		if (
			(usage?.fileCount ?? 0) >= MAX_USER_FILES ||
			(usage?.totalBytes ?? 0) + input.bytes.byteLength > MAX_USER_STORAGE_BYTES
		) {
			return yield* new InvalidArgumentError({ message: "file storage quota exceeded" });
		}

		const trimmedMime = input.mimeType.trim();
		const fileId = crypto.randomUUID();
		const file: FileRow = {
			id: fileId,
			chatId: null,
			userId: input.uid,
			name: input.name.trim() || "file",
			mimeType: trimmedMime.includes("/")
				? trimmedMime
				: (input.fallbackMimeType ?? "application/octet-stream"),
			size: input.bytes.byteLength,
			r2Key: `users/${input.uid}/files/${fileId}`,
			createdAt: DateTime.toEpochMillis(yield* DateTime.now),
		};

		yield* Effect.tryPromise({
			try: () =>
				bucket.put(file.r2Key, input.bytes, { httpMetadata: { contentType: file.mimeType } }),
			catch: errorMessage,
		}).pipe(
			Effect.tapError((error) =>
				Effect.logError("r2_put_failed").pipe(Effect.annotateLogs({ r2Key: file.r2Key, error })),
			),
			Effect.mapError(() => new InternalError({ message: "failed to store file" })),
		);

		yield* d1
			.run("insertFile", (db) =>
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
						file.userId,
						MAX_USER_FILES,
						file.userId,
						file.size,
						MAX_USER_STORAGE_BYTES,
					)
					.run(),
			)
			.pipe(
				Effect.flatMap((result) =>
					(result.meta.changes ?? 0) === 0
						? Effect.fail(new InvalidArgumentError({ message: "file storage quota exceeded" }))
						: Effect.void,
				),
				Effect.onError(() =>
					Effect.tryPromise(() => bucket.delete(file.r2Key)).pipe(
						Effect.catch((error) =>
							Effect.logError("r2_cleanup_failed").pipe(
								Effect.annotateLogs({ r2Key: file.r2Key, error: errorMessage(error) }),
							),
						),
					),
				),
			);

		return file;
	});
}

type FileObjectLoader = (
	r2Key: string,
	options?: R2GetOptions,
) => Effect.Effect<Option.Option<R2ObjectBody>, InternalError>;

const loadHydratedFile = Effect.fnUntraced(function* (
	getFileObject: FileObjectLoader,
	uid: string,
	fileId: string,
) {
	const maybeObject = yield* getFileObject(`users/${uid}/files/${fileId}`);
	if (Option.isNone(maybeObject)) return null;
	const object = maybeObject.value;
	if (object.size > MAX_FILE_BYTES) {
		yield* Effect.tryPromise(() => object.body.cancel()).pipe(Effect.ignore);
		return null;
	}
	const mimeType = object.httpMetadata?.contentType ?? "application/octet-stream";
	const arrayBuffer = yield* Effect.tryPromise({
		try: () => object.arrayBuffer(),
		catch: errorMessage,
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("r2_hydrate_failed").pipe(Effect.annotateLogs({ uid, fileId, error })),
		),
		Effect.mapError(() => new InternalError({ message: "failed to load chat attachments" })),
	);
	const base64 = Buffer.from(arrayBuffer).toString("base64");
	return [fileId, { mimeType, url: `data:${mimeType};base64,${base64}` }] as const;
});

function makeHydrateModelMessages(d1: D1["Service"], getFileObject: FileObjectLoader) {
	return Effect.fn("FileStorage.hydrateModelMessages")(function* (
		messages: readonly UIMessage[],
		uid: string,
	) {
		const recentStart = Math.max(0, messages.length - 5);
		const recentIds = new Set<string>();
		for (let i = messages.length - 1; i >= recentStart && recentIds.size < 4; i -= 1) {
			for (const part of messages[i].parts) {
				if (recentIds.size >= 4) break;
				if (!isFileUIPart(part)) continue;
				const fileId = extractFileIdFromUrl(part.url);
				if (fileId) recentIds.add(fileId);
			}
		}

		const activeFileIds =
			recentIds.size === 0
				? []
				: (yield* d1.run("getActiveFileIds", (db) => {
						const ids = [...recentIds];
						const placeholders = ids.map(() => "?").join(", ");
						return db
							.prepare(
								`SELECT id FROM files WHERE userId = ? AND deletedAt IS NULL AND id IN (${placeholders})`,
							)
							.bind(uid, ...ids)
							.all<{ id: string }>();
					})).results.map((row) => row.id);

		const entries = yield* Effect.forEach(
			activeFileIds,
			(fileId) => loadHydratedFile(getFileObject, uid, fileId),
			{ concurrency: "unbounded" },
		);

		const dataUrls = new Map(entries.filter(Predicate.isNotNull));

		return messages.map((message, index) => ({
			...message,
			parts: message.parts.map((part) => {
				if (!isFileUIPart(part)) return part;
				const fileId = extractFileIdFromUrl(part.url);
				const hydrated = index >= recentStart && fileId ? dataUrls.get(fileId) : undefined;
				if (hydrated) {
					return { ...part, mediaType: hydrated.mimeType, url: hydrated.url };
				}
				return {
					type: "text" as const,
					text: fileId
						? `[File: ${part.filename ?? fileId} (${part.mediaType}), id: ${fileId}]`
						: `[File: ${part.filename ?? "attachment"} (${part.mediaType})]`,
				};
			}),
		}));
	});
}

function makeDeleteFiles(bucket: R2Bucket, d1: D1["Service"]) {
	return Effect.fn("FileStorage.deleteFiles")(function* (files: readonly FileRow[]) {
		if (files.length === 0) {
			return;
		}
		const deleteR2 = Effect.tryPromise(() => bucket.delete(files.map((file) => file.r2Key))).pipe(
			Effect.catch((error) =>
				Effect.logError("r2_cleanup_failed").pipe(
					Effect.annotateLogs({ count: files.length, error: errorMessage(error) }),
				),
			),
		);
		const deleteD1 = d1
			.run("deleteFiles", (db) =>
				db.batch(files.map((file) => db.prepare(DELETE_FILE_SQL).bind(file.id, file.userId))),
			)
			.pipe(
				Effect.catch((error) =>
					Effect.logError("d1_file_cleanup_failed").pipe(
						Effect.annotateLogs({ count: files.length, error: error.message }),
					),
				),
			);
		yield* Effect.all([deleteR2, deleteD1], { concurrency: "unbounded", discard: true });
	});
}

export class FileStorage extends Context.Service<
	FileStorage,
	{
		readonly getFileById: (
			userId: string,
			fileId: string,
		) => Effect.Effect<Option.Option<FileRow>, InternalError>;
		readonly storeFile: (
			input: StoreFileInput,
		) => Effect.Effect<FileRow, InvalidArgumentError | InternalError>;
		readonly deleteFiles: (files: readonly FileRow[]) => Effect.Effect<void>;
		readonly getFileObject: (
			r2Key: string,
			options?: R2GetOptions,
		) => Effect.Effect<Option.Option<R2ObjectBody>, InternalError>;
		readonly readTextObject: (
			object: R2ObjectBody,
			fileId: string,
		) => Effect.Effect<string, InternalError>;
		readonly hydrateModelMessages: (
			messages: readonly UIMessage[],
			uid: string,
		) => Effect.Effect<UIMessage[], InternalError>;
	}
>()("aichat/files/FileStorage") {
	static readonly layer = Layer.effect(
		FileStorage,
		Effect.gen(function* () {
			const env = yield* CloudflareEnv;
			const d1 = yield* D1;

			const getFileById = Effect.fn("FileStorage.getFileById")(function* (
				userId: string,
				fileId: string,
			) {
				const row = yield* d1.run("getFileById", (db) =>
					db
						.prepare(
							`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? AND deletedAt IS NULL LIMIT 1`,
						)
						.bind(fileId, userId)
						.first<FileRow>(),
				);
				return Option.fromNullishOr(row);
			});

			const getFileObject = Effect.fn("FileStorage.getFileObject")(function* (
				r2Key: string,
				options?: R2GetOptions,
			) {
				const object = yield* Effect.tryPromise({
					try: () => env.FILES_BUCKET.get(r2Key, options),
					catch: errorMessage,
				}).pipe(
					Effect.tapError((error) =>
						Effect.logError("r2_get_failed").pipe(Effect.annotateLogs({ r2Key, error })),
					),
					Effect.mapError(() => new InternalError({ message: "failed to read file" })),
				);
				return Option.fromNullishOr(object);
			});

			const readTextObject = Effect.fn("FileStorage.readTextObject")(function* (
				object: R2ObjectBody,
				fileId: string,
			) {
				return yield* Effect.tryPromise({
					try: () => object.text(),
					catch: errorMessage,
				}).pipe(
					Effect.tapError((error) =>
						Effect.logError("r2_text_read_failed").pipe(Effect.annotateLogs({ fileId, error })),
					),
					Effect.mapError(() => new InternalError({ message: "failed to read file" })),
				);
			});

			return FileStorage.of({
				getFileById,
				storeFile: makeStoreFile(env.FILES_BUCKET, d1),
				deleteFiles: makeDeleteFiles(env.FILES_BUCKET, d1),
				getFileObject,
				readTextObject,
				hydrateModelMessages: makeHydrateModelMessages(d1, getFileObject),
			});
		}),
	);
}
