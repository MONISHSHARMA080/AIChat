import { Effect } from "effect";
import { FirebaseAuth } from "./auth/firebase.ts";
import { UserRepository } from "./auth/users.ts";
import { Billing } from "./billing/revenuecat.ts";
import {
	handleChatAgentRequest,
	handleListChatMessagesRequest,
	handleListChatsRequest,
} from "./chat/handlers.ts";
import { handleDownloadFileRequest, handleUploadFileRequest } from "./files/handlers.ts";
import { makeAppLayer } from "./layers.ts";
import {
	handleCreateMcpServerRequest,
	handleDeleteMcpServerRequest,
	handleListMcpServersRequest,
	handleToggleMcpServerRequest,
} from "./mcp/handlers.ts";
import { ModelCatalogService } from "./models/catalog.ts";
import { MethodNotAllowedError, NotFoundError, UnauthenticatedError } from "./platform/errors.ts";
import { runWorkerEffect } from "./platform/runtime.ts";

export { Sandbox } from "@cloudflare/sandbox";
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

	const auth = yield* FirebaseAuth;
	const user = yield* auth.authenticateRequest(request);
	const users = yield* UserRepository;

	if (pathname === "/auth/delete") {
		yield* assertMethod(request, "POST");
		return Response.json(yield* users.softDeleteUser(user));
	}
	if (pathname === "/auth/sync") {
		yield* assertMethod(request, "POST");
		return Response.json(yield* users.upsertUser(user));
	}
	if (yield* users.isDeleted(user.uid)) {
		return yield* new UnauthenticatedError({ message: "account deleted" });
	}

	switch (pathname) {
		case "/usage": {
			yield* assertMethod(request, "GET");
			const billing = yield* Billing;
			return Response.json(yield* billing.getUserUsage(user.uid));
		}
		case "/models": {
			yield* assertMethod(request, "GET");
			const modelCatalog = yield* ModelCatalogService;
			return Response.json(yield* modelCatalog.fetchModelCatalog);
		}
		case "/agents/chat-agent":
			return yield* handleChatAgentRequest(request, user);
		case "/chats/list":
			yield* assertMethod(request, "POST");
			return yield* handleListChatsRequest(request, user);
		case "/chats/messages/list":
			yield* assertMethod(request, "POST");
			return yield* handleListChatMessagesRequest(request, user);
		case "/files":
			yield* assertMethod(request, "POST");
			return yield* handleUploadFileRequest(request, user);
		case "/files/download":
			yield* assertMethod(request, "POST");
			return yield* handleDownloadFileRequest(request, user);
		case "/mcp/servers":
			if (request.method === "GET") {
				return yield* handleListMcpServersRequest(user);
			}
			if (request.method === "POST") {
				return yield* handleCreateMcpServerRequest(request, user);
			}
			return yield* new MethodNotAllowedError({ message: "method not allowed" });
		case "/mcp/servers/toggle":
			yield* assertMethod(request, "POST");
			return yield* handleToggleMcpServerRequest(request, user);
		case "/mcp/servers/delete":
			yield* assertMethod(request, "POST");
			return yield* handleDeleteMcpServerRequest(request, user);
		default:
			return yield* new NotFoundError({ message: "not found" });
	}
});

export default {
	fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		return runWorkerEffect(routeRequest(request), makeAppLayer(env, ctx));
	},
} satisfies ExportedHandler<Env>;
