import { Buffer } from "node:buffer";
import { isFileUIPart, type UIMessage } from "ai";

export const MAX_FILE_BYTES = 10 * 1024 * 1024;
export const MAX_READABLE_TEXT_CHARS = 24_000;

const FILE_URL_PREFIX = "/files/";

export interface StoredFile {
	id: string;
	name: string;
	mimeType: string;
	size: number;
	r2Key: string;
	createdAt: number;
}

export function r2KeyFor(uid: string, fileId: string): string {
	return `users/${uid}/files/${fileId}`;
}

export function fileUrlForId(fileId: string): string {
	return `${FILE_URL_PREFIX}${fileId}`;
}

export function isValidFileId(fileId: string): boolean {
	return (
		fileId.length > 0 &&
		!fileId.includes("/") &&
		!fileId.includes("..") &&
		!fileId.includes("?") &&
		!fileId.includes("#")
	);
}

export function extractFileIdFromUrl(url: string): string | null {
	if (!url.startsWith(FILE_URL_PREFIX)) {
		return null;
	}
	const fileId = url.slice(FILE_URL_PREFIX.length);
	return isValidFileId(fileId) ? fileId : null;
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

export async function storeFileInR2(input: {
	filesBucket: R2Bucket;
	uid: string;
	name: string;
	mimeType: string;
	bytes: Uint8Array;
	fallbackMimeType?: string;
}): Promise<StoredFile> {
	const trimmedMime = input.mimeType.trim();
	const mimeType = trimmedMime.includes("/")
		? trimmedMime
		: (input.fallbackMimeType ?? "application/octet-stream");
	const name = input.name.trim() || "file";
	const id = crypto.randomUUID();
	const r2Key = r2KeyFor(input.uid, id);
	await input.filesBucket.put(r2Key, input.bytes, {
		httpMetadata: { contentType: mimeType },
		customMetadata: { name },
	});
	return {
		id,
		name,
		mimeType,
		size: input.bytes.byteLength,
		r2Key,
		createdAt: Date.now(),
	};
}

export async function deleteFilesFromR2(
	filesBucket: R2Bucket,
	files: readonly StoredFile[],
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
			const object = await filesBucket.get(r2KeyFor(uid, fileId));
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
