import { Effect } from "effect";
import { InternalError } from "../errors.ts";
import { logEvent } from "../logger.ts";

export function queryD1<T>(
	operation: string,
	run: () => Promise<T>,
	message = "database operation failed",
): Effect.Effect<T, InternalError> {
	return Effect.tryPromise({
		try: run,
		catch: (error) => {
			logEvent("error", "d1_query_failed", {
				operation,
				error: error instanceof Error ? error.message : String(error),
			});
			return new InternalError({ message });
		},
	});
}
