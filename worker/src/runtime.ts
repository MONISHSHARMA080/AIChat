import { Cause, Effect, Exit, Option } from "effect";
import { CloudflareEnv, WorkerExecutionContext } from "./env.ts";
import { causeToErrorResponse, type AppError } from "./errors.ts";
import { logEvent } from "./logger.ts";

export async function runWorkerEffect(
	effect: Effect.Effect<Response, AppError, CloudflareEnv | WorkerExecutionContext>,
	env: Env,
	ctx: ExecutionContext,
): Promise<Response> {
	const exit = await Effect.runPromiseExit(
		effect.pipe(
			Effect.provideService(CloudflareEnv, env),
			Effect.provideService(WorkerExecutionContext, ctx),
		),
	);
	if (Exit.isSuccess(exit)) {
		return exit.value;
	}
	return causeToErrorResponse(exit.cause);
}

export function runAgentEffectExit<A, E>(
	effect: Effect.Effect<A, E, CloudflareEnv>,
	env: Env,
): Promise<Exit.Exit<A, E>> {
	return Effect.runPromiseExit(effect.pipe(Effect.provideService(CloudflareEnv, env)));
}

export async function runAgentEffect<A>(
	effect: Effect.Effect<A, AppError, CloudflareEnv>,
	env: Env,
): Promise<A> {
	const exit = await runAgentEffectExit(effect, env);
	if (Exit.isSuccess(exit)) {
		return exit.value;
	}
	const errorOption = Cause.findErrorOption(exit.cause);
	if (Option.isSome(errorOption)) {
		throw errorOption.value;
	}
	logEvent("error", "unhandled_agent_error", {
		error: Cause.pretty(exit.cause),
	});
	throw new Error("internal server error");
}
