import { Effect } from "effect";
import { InternalError } from "./errors.ts";

export const queryD1 = Effect.fnUntraced(function* <T>(
	operation: string,
	run: () => Promise<T>,
	message = "database operation failed",
): Effect.fn.Return<T, InternalError> {
	return yield* Effect.tryPromise({
		try: run,
		catch: (error) => (error instanceof Error ? error.message : String(error)),
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("d1_query_failed").pipe(Effect.annotateLogs({ operation, error })),
		),
		Effect.mapError(() => new InternalError({ message })),
	);
});
