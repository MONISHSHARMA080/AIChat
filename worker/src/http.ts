import { Effect, Schema } from "effect";
import { InvalidArgumentError } from "./errors.ts";

export function parseJsonBody<S extends Schema.Top & { readonly DecodingServices: never }>(
	request: Request,
	schema: S,
	options?: { readonly allowEmpty?: boolean },
): Effect.Effect<S["Type"], InvalidArgumentError> {
	return Effect.gen(function* () {
		const raw = yield* Effect.tryPromise({
			try: () => request.text(),
			catch: () => new InvalidArgumentError({ message: "invalid request body" }),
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
		return yield* Schema.decodeUnknownEffect(schema)(data).pipe(
			Effect.mapError((error) => new InvalidArgumentError({ message: error.message })),
		);
	});
}
