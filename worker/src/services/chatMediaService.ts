import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";
import type { FileRow } from "../types/chat.ts";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;

const FILE_URL_PREFIX = "/files/";

function baseMimeType(mediaType: string): string {
	return mediaType.split(";")[0].trim().toLowerCase();
}

export function isReadableTextMediaType(mediaType: string): boolean {
	const normalized = baseMimeType(mediaType);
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
	bytes: Uint8Array;
	fallbackMimeType?: string;
}): Promise<FileRow> {
	const trimmedMime = input.mimeType.trim();
	const safeMimeType = trimmedMime.includes("/")
		? trimmedMime
		: (input.fallbackMimeType ?? "application/octet-stream");
	const fileName = input.name.trim() || "file";
	const fileId = crypto.randomUUID();
	const r2Key = `users/${input.uid}/files/${fileId}`;
	await input.filesBucket.put(r2Key, input.bytes, {
		httpMetadata: { contentType: safeMimeType },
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
		console.error({
			event: "r2_cleanup_failed",
			count: files.length,
			error: error instanceof Error ? error.message : String(error),
		});
	}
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

	const dataUrls = new Map<string, { mimeType: string; url: string }>();
	await Promise.all(
		[...recentIds].map(async (fileId) => {
			const object = await filesBucket.get(`users/${uid}/files/${fileId}`);
			if (!object) return;
			if (object.size > MAX_FILE_BYTES) {
				await object.body.cancel();
				return;
			}
			const mimeType = object.httpMetadata?.contentType ?? "application/octet-stream";
			const base64 = Buffer.from(await object.arrayBuffer()).toString("base64");
			dataUrls.set(fileId, { mimeType, url: `data:${mimeType};base64,${base64}` });
		}),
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
}
