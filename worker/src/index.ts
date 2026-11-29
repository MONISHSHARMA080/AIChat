import { AppError } from "./errors.ts";
import { handleSyncUserRequest } from "./handlers/authHandler.ts";
import { handleChatAgentRequest } from "./handlers/chatAgentHandler.ts";
import { handleListChatsRequest } from "./handlers/chatListHandler.ts";
import { handleGetChatMessagesRequest } from "./handlers/chatMessagesHandler.ts";
import { handleDownloadFileRequest, handleUploadFileRequest } from "./handlers/filesHandler.ts";
import { handleListModelsRequest } from "./handlers/modelsHandler.ts";
import { handleGetUsageRequest } from "./handlers/usageHandler.ts";
import { authenticateRequest } from "./middleware/firebaseAuth.ts";

export { ChatAgent } from "./agents/chatAgent.ts";

function errorResponse(status: number, code: string, message: string): Response {
	return Response.json({ error: { code, message } }, { status });
}

function assertMethod(request: Request, method: string): void {
	if (request.method !== method) {
		throw new AppError("method-not-allowed", "method not allowed");
	}
}

function normalizePathname(raw: string): string {
	return raw.length > 1 && raw.endsWith("/") ? raw.slice(0, -1) : raw;
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		try {
			const pathname = normalizePathname(new URL(request.url).pathname);

			if (pathname === "/health") {
				assertMethod(request, "GET");
				return Response.json({ status: "ok" });
			}

			const user = await authenticateRequest(request, env);

			switch (pathname) {
				case "/auth/sync":
					assertMethod(request, "POST");
					return await handleSyncUserRequest(env, user);
				case "/usage":
					assertMethod(request, "GET");
					return await handleGetUsageRequest(env, user);
				case "/models":
					assertMethod(request, "GET");
					return await handleListModelsRequest(env, ctx);
				case "/agents/chat-agent":
					return await handleChatAgentRequest(request, env, user);
				case "/chats":
					assertMethod(request, "POST");
					return await handleListChatsRequest(request, env, user);
				case "/chats/messages":
					assertMethod(request, "POST");
					return await handleGetChatMessagesRequest(request, env, user);
				case "/files":
					assertMethod(request, "POST");
					return await handleUploadFileRequest(request, env, user);
				case "/files/download":
					assertMethod(request, "POST");
					return await handleDownloadFileRequest(request, env, user);
				default:
					return errorResponse(404, "not-found", "not found");
			}
		} catch (error) {
			if (error instanceof AppError) {
				return errorResponse(error.status, error.code, error.message);
			}
			console.error(
				JSON.stringify({
					event: "unhandled_worker_error",
					error: error instanceof Error ? error.message : String(error),
				}),
			);
			return errorResponse(500, "internal", "internal server error");
		}
	},
} satisfies ExportedHandler<Env>;
