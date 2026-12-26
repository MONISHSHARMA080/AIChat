import { Context, Effect, Layer } from "effect";
import { CloudflareEnv } from "./env.ts";
import { errorMessage, InternalError } from "./errors.ts";

export class D1 extends Context.Service<
	D1,
	{
		readonly prepare: (sql: string) => D1PreparedStatement;
		readonly run: <T>(
			operation: string,
			execute: (db: D1Database) => Promise<T>,
			message?: string,
		) => Effect.Effect<T, InternalError>;
	}
>()("aichat/platform/D1") {
	static readonly layer = Layer.effect(
		D1,
		Effect.gen(function* () {
			const env = yield* CloudflareEnv;

			const run = Effect.fn("D1.run")(function* <T>(
				operation: string,
				execute: (db: D1Database) => Promise<T>,
				message = "database operation failed",
			): Effect.fn.Return<T, InternalError> {
				return yield* Effect.tryPromise({
					try: () => execute(env.DB),
					catch: errorMessage,
				}).pipe(
					Effect.tapError((error) =>
						Effect.logError("d1_query_failed").pipe(Effect.annotateLogs({ operation, error })),
					),
					Effect.mapError(() => new InternalError({ message })),
				);
			});

			return D1.of({
				prepare: (sql) => env.DB.prepare(sql),
				run,
			});
		}),
	);
}
