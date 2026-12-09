import { Effect } from "effect";
import { authenticateRequest } from "./auth/firebase.ts";
import { upsertUser } from "./auth/users.ts";
import { getUserUsage } from "./billing/revenuecat.ts";
import {
	handleChatAgentRequest,
	handleGetChatMessagesRequest,
	handleListChatsRequest,
} from "./chat/handlers.ts";
import { handleDownloadFileRequest, handleUploadFileRequest } from "./files/handlers.ts";
import { fetchAvailableModels } from "./models/catalog.ts";
import { MethodNotAllowedError, NotFoundError } from "./platform/errors.ts";
import { runWorkerEffect } from "./platform/runtime.ts";

export { ChatAgent } from "./chat/agent.ts";

function assertMethod(request: Request, method: string) {
	if (request.method !== method) {
		return Effect.fail(new MethodNotAllowedError({ message: "method not allowed" }));
	}
	return Effect.void;
}

const routeRequest = Effect.fn("routeRequest")(function* (request: Request) {
	const rawPathname = new URL(request.url).pathname;
	const pathname =
		rawPathname.length > 1 && rawPathname.endsWith("/") ? rawPathname.slice(0, -1) : rawPathname;

	if (pathname === "/health") {
		yield* assertMethod(request, "GET");
		return Response.json({ status: "ok" });
	}

	const user = yield* authenticateRequest(request);

	switch (pathname) {
		case "/auth/sync":
			yield* assertMethod(request, "POST");
			return Response.json(yield* upsertUser(user));
		case "/usage":
			yield* assertMethod(request, "GET");
			return Response.json(yield* getUserUsage(user.uid));
		case "/models":
			yield* assertMethod(request, "GET");
			return Response.json({ models: yield* fetchAvailableModels() });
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

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return runWorkerEffect(routeRequest(request), env, ctx);
	},
} satisfies ExportedHandler<Env>;
