import { Effect, Schema } from "effect";
import { InvalidArgumentError } from "./errors.ts";

export const parseJsonBody = Effect.fnUntraced(function* <A>(
	request: Request,
	schema: Schema.Decoder<A>,
	options?: { allowEmpty?: boolean },
): Effect.fn.Return<A, InvalidArgumentError> {
	const raw = yield* Effect.tryPromise({
		try: () => request.text(),
		catch: () => new InvalidArgumentError({ message: "invalid json body" }),
	});
	let data: unknown = {};
	if (raw.trim().length > 0) {
		data = yield* Effect.try({
			try: (): unknown => JSON.parse(raw),
			catch: () => new InvalidArgumentError({ message: "invalid json body" }),
		});
	} else if (!options?.allowEmpty) {
		return yield* new InvalidArgumentError({ message: "request body required" });
	}
	return yield* Schema.decodeUnknownEffect(schema)(data).pipe(
		Effect.mapError((error) => new InvalidArgumentError({ message: error.message })),
	);
});
