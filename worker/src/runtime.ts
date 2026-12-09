import { Effect, Exit, Layer, ManagedRuntime } from "effect";
import { CloudflareEnv, WorkerExecutionContext } from "./env.ts";
import { causeToErrorResponse, type AppError } from "./errors.ts";
import { FirebaseAuth, FirebaseAuthLive } from "./middleware/firebaseAuth.ts";
import { ChatRepository, ChatRepositoryLive } from "./repositories/chatRepository.ts";
import { UserRepository, UserRepositoryLive } from "./repositories/userRepository.ts";
import { BillingService, BillingServiceLive } from "./services/billingService.ts";
import { ChatMediaService, ChatMediaServiceLive } from "./services/chatMediaService.ts";
import { ModelCatalogService, ModelCatalogServiceLive } from "./services/modelCatalogService.ts";

export type AppServices =
	| FirebaseAuth
	| UserRepository
	| ChatRepository
	| BillingService
	| ModelCatalogService
	| ChatMediaService;

export const AppServicesLive = Layer.mergeAll(
	FirebaseAuthLive,
	UserRepositoryLive,
	ChatRepositoryLive,
	BillingServiceLive,
	ModelCatalogServiceLive,
	ChatMediaServiceLive,
);

const appRuntime = ManagedRuntime.make(AppServicesLive);

export async function runWorkerEffect(
	effect: Effect.Effect<Response, AppError, AppServices | WorkerExecutionContext>,
	env: Env,
	ctx: ExecutionContext,
): Promise<Response> {
	const exit = await appRuntime.runPromiseExit(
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

export function runAgentEffect<A, E>(
	effect: Effect.Effect<A, E, AppServices>,
	env: Env,
): Promise<A> {
	return appRuntime.runPromise(effect.pipe(Effect.provideService(CloudflareEnv, env)));
}

export function runAgentEffectExit<A, E>(
	effect: Effect.Effect<A, E, AppServices>,
	env: Env,
): Promise<Exit.Exit<A, E>> {
	return appRuntime.runPromiseExit(effect.pipe(Effect.provideService(CloudflareEnv, env)));
}
