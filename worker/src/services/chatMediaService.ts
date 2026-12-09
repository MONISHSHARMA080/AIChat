import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";
import { Context, Effect, Layer } from "effect";
import { CloudflareEnv } from "../env.ts";
import { InternalError } from "../errors.ts";
import { logEvent } from "../logger.ts";
import type { FileRow } from "../types/chat.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;

const FILE_URL_PREFIX = "/files/";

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

export class ChatMediaService extends Context.Service<
	ChatMediaService,
	{
		readonly storeFile: (input: StoreFileInput) => Effect.Effect<FileRow, InternalError>;
		readonly deleteFiles: (files: readonly FileRow[]) => Effect.Effect<void>;
		readonly getFileObject: (
			r2Key: string,
			options?: R2GetOptions,
		) => Effect.Effect<R2ObjectBody | null, InternalError>;
		readonly hydrateModelMessages: (
			messages: readonly UIMessage[],
			uid: string,
		) => Effect.Effect<UIMessage[], InternalError>;
	}
>()("aichat/ChatMediaService") {}

export const ChatMediaServiceLive = Layer.succeed(ChatMediaService, {
	storeFile: Effect.fn("ChatMediaService.storeFile")(function* (input: StoreFileInput) {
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
			catch: (error) => {
				logEvent("error", "r2_put_failed", {
					r2Key,
					error: error instanceof Error ? error.message : String(error),
				});
				return new InternalError({ message: "failed to store file" });
			},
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

	deleteFiles: Effect.fn("ChatMediaService.deleteFiles")(function* (files: readonly FileRow[]) {
		if (files.length === 0) {
			return;
		}
		const env = yield* CloudflareEnv;
		yield* Effect.tryPromise({
			try: () => env.FILES_BUCKET.delete(files.map((file) => file.r2Key)),
			catch: (error) => {
				logEvent("error", "r2_cleanup_failed", {
					count: files.length,
					error: error instanceof Error ? error.message : String(error),
				});
				return undefined;
			},
		}).pipe(Effect.catch(() => Effect.void));
	}),

	getFileObject: Effect.fn("ChatMediaService.getFileObject")(function* (
		r2Key: string,
		options?: R2GetOptions,
	) {
		const env = yield* CloudflareEnv;
		return yield* Effect.tryPromise({
			try: () => env.FILES_BUCKET.get(r2Key, options),
			catch: (error) => {
				logEvent("error", "r2_get_failed", {
					r2Key,
					error: error instanceof Error ? error.message : String(error),
				});
				return new InternalError({ message: "failed to read file" });
			},
		});
	}),

	hydrateModelMessages: Effect.fn("ChatMediaService.hydrateModelMessages")(function* (
		messages: readonly UIMessage[],
		uid: string,
	) {
		const env = yield* CloudflareEnv;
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
				Effect.tryPromise({
					try: async () => {
						const object = await env.FILES_BUCKET.get(`users/${uid}/files/${fileId}`);
						if (!object) return null;
						if (object.size > MAX_FILE_BYTES) {
							await object.body.cancel();
							return null;
						}
						const mimeType = object.httpMetadata?.contentType ?? "application/octet-stream";
						const base64 = Buffer.from(await object.arrayBuffer()).toString("base64");
						return [fileId, { mimeType, url: `data:${mimeType};base64,${base64}` }] as const;
					},
					catch: (error) => {
						logEvent("error", "r2_hydrate_failed", {
							uid,
							fileId,
							error: error instanceof Error ? error.message : String(error),
						});
						return new InternalError({ message: "failed to load chat attachments" });
					},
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
	}),
});
