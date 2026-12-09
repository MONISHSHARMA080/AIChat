import { Effect } from "effect";
import { z } from "zod";
import { InvalidArgumentError } from "./errors.ts";

export function parseJsonBody<T>(
	request: Request,
	schema: z.ZodType<T>,
	options?: { allowEmpty?: boolean },
): Effect.Effect<T, InvalidArgumentError> {
	return Effect.gen(function* () {
		const raw = yield* Effect.tryPromise({
			try: () => request.text(),
			catch: () => new InvalidArgumentError({ message: "invalid json body" }),
		});
		let data: unknown = {};
		if (raw.trim().length > 0) {
			data = yield* Effect.try({
				try: () => JSON.parse(raw) as unknown,
				catch: () => new InvalidArgumentError({ message: "invalid json body" }),
			});
		} else if (!options?.allowEmpty) {
			return yield* new InvalidArgumentError({ message: "request body required" });
		}
		const parsed = schema.safeParse(data);
		if (!parsed.success) {
			return yield* new InvalidArgumentError({ message: z.prettifyError(parsed.error) });
		}
		return parsed.data;
	});
}
