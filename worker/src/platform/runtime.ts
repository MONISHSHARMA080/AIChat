import { Cause, Effect, Exit, Layer, Logger, Option } from "effect";
import { FetchHttpClient } from "effect/http";
import { D1 } from "./d1.ts";
import { CloudflareEnv, WorkerExecutionContext } from "./env.ts";
import { toErrorResponse, type AppError } from "./errors.ts";

export const jsonLoggerLayer = Logger.layer([Logger.consoleJson]);

export function makePlatformLayer(env: Env, ctx: Pick<ExecutionContext, "waitUntil">) {
	const base = Layer.mergeAll(
		CloudflareEnv.layer(env),
		WorkerExecutionContext.layer(ctx),
		FetchHttpClient.layer,
		jsonLoggerLayer,
	);
	return D1.layer.pipe(Layer.provideMerge(base));
}

export function logErrorSync(event: string, fields: Record<string, unknown>): void {
	Effect.runSync(
		Effect.logError(event).pipe(Effect.annotateLogs(fields), Effect.provide(jsonLoggerLayer)),
	);
}

export async function runWorkerEffect<R>(
	effect: Effect.Effect<Response, AppError, R>,
	layer: Layer.Layer<R>,
): Promise<Response> {
	const exit = await Effect.runPromiseExit(effect.pipe(Effect.provide(layer)));
	if (Exit.isSuccess(exit)) {
		return exit.value;
	}
	const errorOption = Cause.findErrorOption(exit.cause);
	if (Option.isSome(errorOption)) {
		return toErrorResponse(errorOption.value);
	}
	logErrorSync("unhandled_worker_error", { error: Cause.pretty(exit.cause) });
	return Response.json(
		{ error: { code: "internal", message: "internal server error" } },
		{ status: 500 },
	);
}

export function unwrapAgentExit<A>(exit: Exit.Exit<A, AppError>): A {
	if (Exit.isSuccess(exit)) {
		return exit.value;
	}
	const errorOption = Cause.findErrorOption(exit.cause);
	if (Option.isSome(errorOption)) {
		throw errorOption.value;
	}
	logErrorSync("unhandled_agent_error", { error: Cause.pretty(exit.cause) });
	throw new Error("internal server error");
}
