import { z } from "zod";

export const REQUEST_TIMEOUT_MS = 15_000;

type ErrorCode =
	| "unauthenticated"
	| "invalid-argument"
	| "not-found"
	| "method-not-allowed"
	| "unavailable"
	| "internal";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
	unauthenticated: 401,
	"invalid-argument": 400,
	"not-found": 404,
	"method-not-allowed": 405,
	unavailable: 503,
	internal: 500,
};

export class AppError extends Error {
	readonly code: ErrorCode;
	readonly status: number;

	constructor(code: ErrorCode, message: string) {
		super(message);
		this.name = "AppError";
		this.code = code;
		this.status = STATUS_BY_CODE[code];
	}
}

export function requireEnv(value: string | undefined, name: string): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		console.error(JSON.stringify({ event: "invalid_environment", missing: name }));
		throw new AppError("internal", "server misconfigured");
	}
	return trimmed;
}

export function parsePositiveNumber(
	value: string | undefined,
	name: string,
	fallback?: number,
): number {
	const raw = value?.trim() ?? "";
	if (!raw && fallback !== undefined) {
		return fallback;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		console.error(JSON.stringify({ event: "invalid_environment", invalid: name }));
		throw new AppError("internal", "server misconfigured");
	}
	return parsed;
}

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

export async function resolveOrThrowUnavailable<T>(
	operation: Promise<T>,
	message: string,
): Promise<T> {
	return operation.catch((error) => {
		if (error instanceof AppError) {
			throw error;
		}
		console.error(
			JSON.stringify({
				event: "dependency_unavailable",
				message,
				error: error instanceof Error ? error.message : String(error),
			}),
		);
		throw new AppError("unavailable", message);
	});
}
