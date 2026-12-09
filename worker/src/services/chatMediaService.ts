import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";
import { logEvent } from "../logger.ts";
import type { FileRow } from "../types/chat.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;

const MAX_HYDRATED_TOTAL_BYTES = 8 * 1024 * 1024;
const MAX_INLINE_TEXT_BYTES = 16 * 1024;
const FILE_URL_PREFIX = "/files/";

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

export async function storeFileInR2(input: {
	filesBucket: R2Bucket;
	uid: string;
	chatId: string | null;
	name: string;
	mimeType: string;
	body: ReadableStream | Uint8Array;
	size: number;
	fallbackMimeType?: string;
}): Promise<FileRow> {
	const trimmedMime = input.mimeType.trim();
	const safeMimeType = trimmedMime.includes("/")
		? trimmedMime
		: (input.fallbackMimeType ?? "application/octet-stream");
	const fileName = input.name.trim() || "file";
	const fileId = crypto.randomUUID();
	const r2Key = `users/${input.uid}/files/${fileId}`;
	await input.filesBucket.put(r2Key, input.body, {
		httpMetadata: { contentType: safeMimeType },
	});
	return {
		id: fileId,
		chatId: input.chatId,
		userId: input.uid,
		name: fileName,
		mimeType: safeMimeType,
		size: input.size,
		r2Key,
		createdAt: Date.now(),
	};
}

export async function deleteFilesFromR2(
	filesBucket: R2Bucket,
	files: readonly FileRow[],
): Promise<void> {
	if (files.length === 0) {
		return;
	}
	try {
		await filesBucket.delete(files.map((file) => file.r2Key));
	} catch (error) {
		logEvent("error", "r2_cleanup_failed", {
			count: files.length,
			error: error instanceof Error ? error.message : String(error),
		});
	}
}

type HydratedFile =
	| { kind: "data-url"; mimeType: string; url: string }
	| { kind: "inline-text"; mimeType: string; content: string };

async function loadHydratedFiles(
	fileIds: readonly string[],
	filesBucket: R2Bucket,
	uid: string,
): Promise<Map<string, HydratedFile>> {
	const fetched = await Promise.all(
		fileIds.map(async (fileId) => ({
			fileId,
			object: await filesBucket.get(`users/${uid}/files/${fileId}`),
		})),
	);

	const hydrated = new Map<string, HydratedFile>();
	let remainingBytes = MAX_HYDRATED_TOTAL_BYTES;

	for (const { fileId, object } of fetched) {
		if (!object) continue;
		const mimeType = object.httpMetadata?.contentType ?? "application/octet-stream";
		const normalizedMime = mimeType.split(";")[0].trim().toLowerCase();
		const isMultimodal =
			(normalizedMime.startsWith("image/") && normalizedMime !== "image/svg+xml") ||
			normalizedMime === "application/pdf" ||
			normalizedMime.startsWith("audio/");

		if (object.size > MAX_FILE_BYTES || object.size > remainingBytes) {
			await object.body.cancel();
			continue;
		}
		if (isReadableTextMediaType(mimeType)) {
			if (object.size <= MAX_INLINE_TEXT_BYTES) {
				remainingBytes -= object.size;
				hydrated.set(fileId, {
					kind: "inline-text",
					mimeType,
					content: (await object.text()).toWellFormed(),
				});
			} else {
				await object.body.cancel();
			}
			continue;
		}
		if (isMultimodal) {
			remainingBytes -= object.size;
			const base64 = Buffer.from(await object.arrayBuffer()).toString("base64");
			hydrated.set(fileId, {
				kind: "data-url",
				mimeType,
				url: `data:${mimeType};base64,${base64}`,
			});
			continue;
		}
		await object.body.cancel();
	}

	return hydrated;
}

export async function hydrateModelMessages(
	messages: readonly UIMessage[],
	filesBucket: R2Bucket,
	uid: string,
): Promise<UIMessage[]> {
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

	const hydratedFiles = await loadHydratedFiles([...recentIds], filesBucket, uid);

	return messages.map((message, index) => ({
		...message,
		parts: message.parts.map((part) => {
			if (!isFileUIPart(part)) return part;
			const fileId = extractFileIdFromUrl(part.url);
			const hydrated = index >= recentStart && fileId ? hydratedFiles.get(fileId) : undefined;
			if (hydrated?.kind === "data-url") {
				return { ...part, mediaType: hydrated.mimeType, url: hydrated.url };
			}
			if (hydrated?.kind === "inline-text") {
				return {
					type: "text" as const,
					text: `[File: ${part.filename ?? fileId} (${hydrated.mimeType}), id: ${fileId}]\n${hydrated.content}`,
				};
			}
			return {
				type: "text" as const,
				text: fileId
					? `[File: ${part.filename ?? fileId} (${part.mediaType}), id: ${fileId}]`
					: `[File: ${part.filename ?? "attachment"} (${part.mediaType})]`,
			};
		}),
	}));
}
