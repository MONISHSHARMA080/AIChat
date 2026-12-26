import { Context, Effect, Layer } from "effect";
import { InternalError } from "./errors.ts";

export const REQUEST_TIMEOUT_MS = 15_000;

export class CloudflareEnv extends Context.Service<CloudflareEnv, Env>()("aichat/CloudflareEnv") {
	static layer(env: Env): Layer.Layer<CloudflareEnv> {
		return Layer.succeed(CloudflareEnv, env);
	}
}

export class WorkerExecutionContext extends Context.Service<
	WorkerExecutionContext,
	Pick<ExecutionContext, "waitUntil">
>()("aichat/WorkerExecutionContext") {
	static layer(ctx: Pick<ExecutionContext, "waitUntil">): Layer.Layer<WorkerExecutionContext> {
		return Layer.succeed(WorkerExecutionContext, ctx);
	}
}

type StringEnvKey = {
	[K in keyof Env]: Env[K] extends string | undefined ? K : never;
}[keyof Env];

export const requireEnv = Effect.fnUntraced(function* (
	name: StringEnvKey,
): Effect.fn.Return<string, InternalError, CloudflareEnv> {
	const env = yield* CloudflareEnv;
	const value = env[name];
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) {
		yield* Effect.logError("invalid_environment").pipe(Effect.annotateLogs({ missing: name }));
		return yield* new InternalError({ message: "server misconfigured" });
	}
	return trimmed;
});

export const parsePositiveNumberEnv = Effect.fnUntraced(function* (
	name: StringEnvKey,
	fallback?: number,
): Effect.fn.Return<number, InternalError, CloudflareEnv> {
	const env = yield* CloudflareEnv;
	const value = env[name];
	const raw = typeof value === "string" ? value.trim() : "";
	if (!raw && fallback !== undefined) {
		return fallback;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		yield* Effect.logError("invalid_environment").pipe(Effect.annotateLogs({ invalid: name }));
		return yield* new InternalError({ message: "server misconfigured" });
	}
	return parsed;
});

export const waitUntilEffect = Effect.fnUntraced(function* <R>(
	effect: Effect.Effect<void, never, R>,
): Effect.fn.Return<void, never, WorkerExecutionContext | R> {
	const ctx = yield* WorkerExecutionContext;
	const context = yield* Effect.context<R>();
	ctx.waitUntil(Effect.runPromiseWith(context)(effect));
});
