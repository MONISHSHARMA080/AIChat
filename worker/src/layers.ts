import { Layer } from "effect";
import { FirebaseAuth } from "./auth/firebase.ts";
import { UserRepository } from "./auth/users.ts";
import { Billing } from "./billing/revenuecat.ts";
import { ChatRepository } from "./chat/repository.ts";
import { ChatSandbox } from "./chat/sandbox.ts";
import { ChatSession } from "./chat/session.ts";
import { FileStorage } from "./files/storage.ts";
import { McpRepository } from "./mcp/repository.ts";
import { ModelCatalogService } from "./models/catalog.ts";
import { makePlatformLayer } from "./platform/runtime.ts";

export function makeAppLayer(env: Env, ctx: Pick<ExecutionContext, "waitUntil">) {
	const platformLayer = makePlatformLayer(env, ctx);
	const domainLayer = Layer.mergeAll(
		FirebaseAuth.layer,
		UserRepository.layer,
		Billing.layer,
		ModelCatalogService.layer,
		FileStorage.layer,
		ChatRepository.layer,
		ChatSandbox.layer,
		ChatSession.layer,
		McpRepository.layer,
	);
	return domainLayer.pipe(Layer.provideMerge(platformLayer));
}

export type AppServices = Layer.Success<ReturnType<typeof makeAppLayer>>;
