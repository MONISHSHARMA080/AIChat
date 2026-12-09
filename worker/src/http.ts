import { z } from "zod";
import { AppError } from "./errors.ts";

const MAX_JSON_BODY_BYTES = 64 * 1024;

export async function parseJsonBody<T>(
	request: Request,
	schema: z.ZodType<T>,
	options?: { allowEmpty?: boolean },
): Promise<T> {
	const contentLength = Number(request.headers.get("Content-Length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_JSON_BODY_BYTES) {
		throw new AppError("invalid-argument", "request body too large");
	}
	const raw = await request.text();
	if (new TextEncoder().encode(raw).byteLength > MAX_JSON_BODY_BYTES) {
		throw new AppError("invalid-argument", "request body too large");
	}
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
		throw new AppError("invalid-argument", z.prettifyError(parsed.error));
	}
	return parsed.data;
}
