import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";
import { Effect } from "effect";
import { queryD1 } from "../platform/d1.ts";
import { CloudflareEnv } from "../platform/env.ts";
import { InternalError } from "../platform/errors.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;

const FILE_URL_PREFIX = "/files/";
const FILE_COLUMNS = "id, chatId, userId, name, mimeType, size, r2Key, createdAt";
const INSERT_FILE_SQL = `INSERT INTO files (${FILE_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;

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
	chatId: string | null;
	name: string;
	mimeType: string;
	bytes: Uint8Array;
	fallbackMimeType?: string;
}

export function isReadableTextMediaType(mediaType: string): boolean {
	const normalized = mediaType.split(";")[0].trim().toLowerCase();
	return (
		normalized.startsWith("text/") ||
		normalized === "application/json" ||
		normalized === "application/xml" ||
		normalized === "application/javascript" ||
		normalized === "image/svg+xml"
	);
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

export const insertFile = Effect.fn("insertFile")(function* (file: FileRow) {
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
});

export const getFileById = Effect.fn("getFileById")(function* (userId: string, fileId: string) {
	const env = yield* CloudflareEnv;
	return yield* queryD1("getFileById", () =>
		env.DB.prepare(`SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND userId = ? LIMIT 1`)
			.bind(fileId, userId)
			.first<FileRow>(),
	);
});

export const storeFile = Effect.fn("storeFile")(function* (input: StoreFileInput) {
	const env = yield* CloudflareEnv;
	const trimmedMime = input.mimeType.trim();
	const safeMimeType = trimmedMime.includes("/")
		? trimmedMime
		: (input.fallbackMimeType ?? "application/octet-stream");
	const fileName = input.name.trim() || "file";
	const fileId = crypto.randomUUID();
	const r2Key = `users/${input.uid}/files/${fileId}`;

	yield* Effect.tryPromise({
		try: () =>
			env.FILES_BUCKET.put(r2Key, input.bytes, {
				httpMetadata: { contentType: safeMimeType },
			}),
		catch: (error) => (error instanceof Error ? error.message : String(error)),
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("r2_put_failed").pipe(Effect.annotateLogs({ r2Key, error })),
		),
		Effect.mapError(() => new InternalError({ message: "failed to store file" })),
	);

	return {
		id: fileId,
		chatId: input.chatId,
		userId: input.uid,
		name: fileName,
		mimeType: safeMimeType,
		size: input.bytes.byteLength,
		r2Key,
		createdAt: Date.now(),
	} satisfies FileRow;
});

export const deleteFiles = Effect.fn("deleteFiles")(function* (files: readonly FileRow[]) {
	if (files.length === 0) {
		return;
	}
	const env = yield* CloudflareEnv;
	yield* Effect.tryPromise(() => env.FILES_BUCKET.delete(files.map((file) => file.r2Key))).pipe(
		Effect.catch((error) =>
			Effect.logError("r2_cleanup_failed").pipe(
				Effect.annotateLogs({
					count: files.length,
					error: error instanceof Error ? error.message : String(error),
				}),
			),
		),
	);
});

export const getFileObject = Effect.fn("getFileObject")(function* (
	r2Key: string,
	options?: R2GetOptions,
) {
	const env = yield* CloudflareEnv;
	return yield* Effect.tryPromise({
		try: () => env.FILES_BUCKET.get(r2Key, options),
		catch: (error) => (error instanceof Error ? error.message : String(error)),
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("r2_get_failed").pipe(Effect.annotateLogs({ r2Key, error })),
		),
		Effect.mapError(() => new InternalError({ message: "failed to read file" })),
	);
});

export const hydrateModelMessages = Effect.fn("hydrateModelMessages")(function* (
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

	const entries = yield* Effect.forEach(
		[...recentIds],
		(fileId) =>
			Effect.gen(function* () {
				const object = yield* getFileObject(`users/${uid}/files/${fileId}`);
				if (!object) return null;
				if (object.size > MAX_FILE_BYTES) {
					yield* Effect.promise(() => object.body.cancel().catch(() => undefined));
					return null;
				}
				const mimeType = object.httpMetadata?.contentType ?? "application/octet-stream";
				const arrayBuffer = yield* Effect.tryPromise({
					try: () => object.arrayBuffer(),
					catch: (error) => (error instanceof Error ? error.message : String(error)),
				}).pipe(
					Effect.tapError((error) =>
						Effect.logError("r2_hydrate_failed").pipe(Effect.annotateLogs({ uid, fileId, error })),
					),
					Effect.mapError(() => new InternalError({ message: "failed to load chat attachments" })),
				);
				const base64 = Buffer.from(arrayBuffer).toString("base64");
				return [fileId, { mimeType, url: `data:${mimeType};base64,${base64}` }] as const;
			}),
		{ concurrency: "unbounded" },
	);

	const dataUrls = new Map(entries.filter((entry) => entry !== null));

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
