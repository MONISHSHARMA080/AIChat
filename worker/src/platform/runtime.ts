import { Cause, Effect, Exit, Logger, Option } from "effect";
import { CloudflareEnv, WorkerExecutionContext } from "./env.ts";
import { toErrorResponse, type AppError } from "./errors.ts";

export const jsonLoggerLayer = Logger.layer([Logger.consoleJson]);

export function logErrorSync(event: string, fields: Record<string, unknown>): void {
	Effect.runSync(
		Effect.logError(event).pipe(Effect.annotateLogs(fields), Effect.provide(jsonLoggerLayer)),
	);
}

export async function runWorkerEffect(
	effect: Effect.Effect<Response, AppError, CloudflareEnv | WorkerExecutionContext>,
	env: Env,
	ctx: ExecutionContext,
): Promise<Response> {
	const exit = await Effect.runPromiseExit(
		effect.pipe(
			Effect.provideService(CloudflareEnv, env),
			Effect.provideService(WorkerExecutionContext, ctx),
			Effect.provide(jsonLoggerLayer),
		),
	);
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

export function runAgentEffectExit<A, E>(
	effect: Effect.Effect<A, E, CloudflareEnv | WorkerExecutionContext>,
	env: Env,
	ctx: Pick<ExecutionContext, "waitUntil">,
): Promise<Exit.Exit<A, E>> {
	return Effect.runPromiseExit(
		effect.pipe(
			Effect.provideService(CloudflareEnv, env),
			Effect.provideService(WorkerExecutionContext, ctx),
			Effect.provide(jsonLoggerLayer),
		),
	);
}

export async function runAgentEffect<A>(
	effect: Effect.Effect<A, AppError, CloudflareEnv | WorkerExecutionContext>,
	env: Env,
	ctx: Pick<ExecutionContext, "waitUntil">,
): Promise<A> {
	const exit = await runAgentEffectExit(effect, env, ctx);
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
