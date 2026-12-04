import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";
import { Context, Effect, Layer, Option } from "effect";
import { WorkerEnv } from "../env.ts";
import { StorageError } from "../errors.ts";
import type { FileRow } from "../types/chat.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;

const FILE_URL_PREFIX = "/files/";

export interface StoreFileInput {
	readonly uid: string;
	readonly chatId: string | null;
	readonly name: string;
	readonly mimeType: string;
	readonly bytes: Uint8Array;
	readonly fallbackMimeType?: string;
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

function hydrateRecentMessages(
	filesBucket: R2Bucket,
	messages: readonly UIMessage[],
	uid: string,
): Effect.Effect<UIMessage[], StorageError> {
	return Effect.gen(function* () {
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

		const dataUrls = new Map<string, { mimeType: string; url: string }>();
		yield* Effect.forEach(
			[...recentIds],
			(fileId) =>
				Effect.gen(function* () {
					const object = yield* Effect.tryPromise({
						try: () => filesBucket.get(`users/${uid}/files/${fileId}`),
						catch: (cause) => new StorageError({ message: "failed to read file from R2", cause }),
					});
					if (!object) return;
					if (object.size > MAX_FILE_BYTES) {
						yield* Effect.tryPromise({
							try: () => object.body.cancel(),
							catch: () => undefined,
						}).pipe(Effect.ignore);
						return;
					}
					const mimeType = object.httpMetadata?.contentType ?? "application/octet-stream";
					const arrayBuffer = yield* Effect.tryPromise({
						try: () => object.arrayBuffer(),
						catch: (cause) => new StorageError({ message: "failed to read file bytes", cause }),
					});
					const base64 = Buffer.from(arrayBuffer).toString("base64");
					dataUrls.set(fileId, { mimeType, url: `data:${mimeType};base64,${base64}` });
				}),
			{ concurrency: "unbounded" },
		);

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

export class ChatMediaService extends Context.Service<
	ChatMediaService,
	{
		readonly storeFile: (input: StoreFileInput) => Effect.Effect<FileRow, StorageError>;
		readonly getFileObject: (
			r2Key: string,
			options?: R2GetOptions,
		) => Effect.Effect<Option.Option<R2ObjectBody>, StorageError>;
		readonly deleteFiles: (files: readonly FileRow[]) => Effect.Effect<void>;
		readonly hydrateModelMessages: (
			messages: readonly UIMessage[],
			uid: string,
		) => Effect.Effect<UIMessage[], StorageError>;
	}
>()("ChatMediaService") {
	static readonly layer = Layer.effect(
		ChatMediaService,
		Effect.gen(function* () {
			const { FILES_BUCKET: filesBucket } = yield* WorkerEnv;

			return {
				storeFile: Effect.fn("ChatMediaService.storeFile")(function* (input: StoreFileInput) {
					const trimmedMime = input.mimeType.trim();
					const safeMimeType = trimmedMime.includes("/")
						? trimmedMime
						: (input.fallbackMimeType ?? "application/octet-stream");
					const fileName = input.name.trim() || "file";
					const fileId = crypto.randomUUID();
					const r2Key = `users/${input.uid}/files/${fileId}`;
					yield* Effect.tryPromise({
						try: () =>
							filesBucket.put(r2Key, input.bytes, {
								httpMetadata: { contentType: safeMimeType },
							}),
						catch: (cause) => new StorageError({ message: "failed to store file in R2", cause }),
					});
					return {
						id: fileId,
						chatId: input.chatId,
						userId: input.uid,
						name: fileName,
						mimeType: safeMimeType,
						size: input.bytes.byteLength,
						r2Key,
						createdAt: Date.now(),
					};
				}),

				getFileObject: (r2Key, options) =>
					Effect.tryPromise({
						try: () => filesBucket.get(r2Key, options),
						catch: (cause) => new StorageError({ message: "failed to read file from R2", cause }),
					}).pipe(Effect.map(Option.fromNullishOr)),

				deleteFiles: (files) =>
					files.length === 0
						? Effect.void
						: Effect.tryPromise({
								try: () => filesBucket.delete(files.map((file) => file.r2Key)),
								catch: (cause) => cause,
							}).pipe(
								Effect.catch((cause) =>
									Effect.logError("r2_cleanup_failed", {
										count: files.length,
										error: cause instanceof Error ? cause.message : String(cause),
									}),
								),
							),

				hydrateModelMessages: (messages, uid) => hydrateRecentMessages(filesBucket, messages, uid),
			};
		}),
	);
}
