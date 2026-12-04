import { Layer, Logger, ManagedRuntime } from "effect";
import { WorkerEnv, WorkerExecutionContext } from "./env.ts";
import { FirebaseAuth } from "./middleware/firebaseAuth.ts";
import { ChatRepository } from "./repositories/chatRepository.ts";
import { UserRepository } from "./repositories/userRepository.ts";
import { BillingService } from "./services/billingService.ts";
import { ChatMediaService } from "./services/chatMediaService.ts";
import { ModelCatalogService } from "./services/modelCatalogService.ts";

const JsonLoggerLayer = Logger.layer([Logger.consoleJson]);

export type AgentRuntime = ManagedRuntime.ManagedRuntime<
	WorkerEnv | ChatRepository | BillingService | ChatMediaService,
	never
>;

export function makeAgentRuntime(env: Env): AgentRuntime {
	const baseLayer = Layer.mergeAll(Layer.succeed(WorkerEnv, env), JsonLoggerLayer);
	return ManagedRuntime.make(
		Layer.mergeAll(ChatRepository.layer, BillingService.layer, ChatMediaService.layer).pipe(
			Layer.provideMerge(baseLayer),
		),
	);
}

export function makeWorkerLayer(env: Env, ctx: ExecutionContext) {
	const baseLayer = Layer.mergeAll(
		Layer.succeed(WorkerEnv, env),
		Layer.succeed(WorkerExecutionContext, ctx),
		JsonLoggerLayer,
	);
	return Layer.mergeAll(
		FirebaseAuth.layer,
		UserRepository.layer,
		ChatRepository.layer,
		BillingService.layer,
		ChatMediaService.layer,
		ModelCatalogService.layer,
	).pipe(Layer.provideMerge(baseLayer));
}
