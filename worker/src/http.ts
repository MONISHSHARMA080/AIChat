import { z } from "zod";
import { AppError } from "./errors.ts";

export async function parseJsonBody<T>(
	request: Request,
	schema: z.ZodType<T>,
	options?: { allowEmpty?: boolean },
): Promise<T> {
	const raw = await request.text();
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
