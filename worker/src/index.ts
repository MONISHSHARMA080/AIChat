import { Effect } from "effect";
import { MethodNotAllowedError, NotFoundError } from "./errors.ts";
import { handleSyncUserRequest } from "./handlers/authHandler.ts";
import { handleChatAgentRequest } from "./handlers/chatAgentHandler.ts";
import { handleListChatsRequest } from "./handlers/chatListHandler.ts";
import { handleGetChatMessagesRequest } from "./handlers/chatMessagesHandler.ts";
import { handleDownloadFileRequest, handleUploadFileRequest } from "./handlers/filesHandler.ts";
import { handleListModelsRequest } from "./handlers/modelsHandler.ts";
import { handleGetUsageRequest } from "./handlers/usageHandler.ts";
import { FirebaseAuth } from "./middleware/firebaseAuth.ts";
import { runWorkerEffect } from "./runtime.ts";

export { ChatAgent } from "./agents/chatAgent.ts";

function assertMethod(request: Request, method: string) {
	if (request.method !== method) {
		return Effect.fail(new MethodNotAllowedError({ message: "method not allowed" }));
	}
	return Effect.void;
}

function routeRequest(request: Request) {
	return Effect.gen(function* () {
		const rawPathname = new URL(request.url).pathname;
		const pathname =
			rawPathname.length > 1 && rawPathname.endsWith("/")
				? rawPathname.slice(0, -1)
				: rawPathname;

		if (pathname === "/health") {
			yield* assertMethod(request, "GET");
			return Response.json({ status: "ok" });
		}

		const auth = yield* FirebaseAuth;
		const user = yield* auth.authenticateRequest(request);

		switch (pathname) {
			case "/auth/sync":
				yield* assertMethod(request, "POST");
				return yield* handleSyncUserRequest(user);
			case "/usage":
				yield* assertMethod(request, "GET");
				return yield* handleGetUsageRequest(user);
			case "/models":
				yield* assertMethod(request, "GET");
				return yield* handleListModelsRequest();
			case "/agents/chat-agent":
				return yield* handleChatAgentRequest(request, user);
			case "/chats":
				yield* assertMethod(request, "POST");
				return yield* handleListChatsRequest(request, user);
			case "/chats/messages":
				yield* assertMethod(request, "POST");
				return yield* handleGetChatMessagesRequest(request, user);
			case "/files":
				yield* assertMethod(request, "POST");
				return yield* handleUploadFileRequest(request, user);
			case "/files/download":
				yield* assertMethod(request, "POST");
				return yield* handleDownloadFileRequest(request, user);
			default:
				return yield* new NotFoundError({ message: "not found" });
		}
	});
}

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return runWorkerEffect(routeRequest(request), env, ctx);
	},
} satisfies ExportedHandler<Env>;
