import { z } from "zod";
import { AppError } from "./errors.ts";

const MAX_JSON_BODY_BYTES = 64 * 1024;
const TEXT_DECODER = new TextDecoder();

async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
	const contentLength = request.headers.get("Content-Length");
	if (contentLength !== null) {
		const parsedLength = Number(contentLength);
		if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
			throw new AppError("invalid-argument", "request body too large");
		}
	}
	if (!request.body) {
		return "";
	}
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let totalBytes = 0;
	try {
		while (true) {
			const { done, value } = await reader.read();
			if (done) {
				break;
			}
			totalBytes += value.byteLength;
			if (totalBytes > maxBytes) {
				await reader.cancel();
				throw new AppError("invalid-argument", "request body too large");
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const combined = new Uint8Array(totalBytes);
	let offset = 0;
	for (const chunk of chunks) {
		combined.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return TEXT_DECODER.decode(combined);
}

export async function parseJsonBody<T>(
	request: Request,
	schema: z.ZodType<T>,
	options?: { allowEmpty?: boolean },
): Promise<T> {
	const raw = await readBoundedText(request, MAX_JSON_BODY_BYTES);
	let data: unknown = {};
	if (raw.trim().length > 0) {
		try {
			data = JSON.parse(raw);
		} catch {
			throw new AppError("invalid-argument", "invalid json body");
		}
	} else if (!options?.allowEmpty) {
		throw new AppError("invalid-argument", "request body required");
	}
	const parsed = schema.safeParse(data);
	if (!parsed.success) {
		throw new AppError("invalid-argument", "invalid request body");
	}
	return parsed.data;
}
