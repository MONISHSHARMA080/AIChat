import { getModelCatalogConfig, getRevenueCatConfig } from "./env.ts";
import { AppError, resolveOrThrowUnavailable } from "./errors.ts";
import {
	handleChatAgentRequest,
	handleGetChatMessagesRequest,
	handleListChatsRequest,
} from "./handlers/chatHandler.ts";
import { handleDownloadFileRequest, handleUploadFileRequest } from "./handlers/filesHandler.ts";
import { logEvent } from "./logger.ts";
import { authenticateRequest } from "./middleware/firebaseAuth.ts";
import { upsertUser } from "./repositories/userRepository.ts";
import { getUserUsage } from "./services/billingService.ts";
import { fetchAvailableModels } from "./services/modelCatalogService.ts";

export { ChatAgent } from "./agents/chatAgent.ts";

function errorResponse(status: number, code: string, message: string): Response {
	return Response.json({ error: { code, message } }, { status });
}

function assertMethod(request: Request, method: string): void {
	if (request.method !== method) {
		throw new AppError("method-not-allowed", "method not allowed");
	}
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		try {
			const rawPathname = new URL(request.url).pathname;
			const pathname =
				rawPathname.length > 1 && rawPathname.endsWith("/")
					? rawPathname.slice(0, -1)
					: rawPathname;

			if (pathname === "/health") {
				assertMethod(request, "GET");
				return Response.json({ status: "ok" });
			}

			const user = await authenticateRequest(request, env);

			switch (pathname) {
				case "/auth/sync":
					assertMethod(request, "POST");
					return Response.json(await upsertUser(env.DB, user));
				case "/usage":
					assertMethod(request, "GET");
					return Response.json(
						await resolveOrThrowUnavailable(
							getUserUsage(getRevenueCatConfig(env), user.uid),
							"balance is temporarily unavailable",
						),
					);
				case "/models":
					assertMethod(request, "GET");
					return Response.json({
						models: await resolveOrThrowUnavailable(
							fetchAvailableModels({ ...getModelCatalogConfig(env), ctx }),
							"could not load models",
						),
					});
				case "/agents/chat-agent":
					assertMethod(request, "GET");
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
			logEvent("error", "unhandled_worker_error", {
				error: error instanceof Error ? error.message : String(error),
			});
			return errorResponse(500, "internal", "internal server error");
		}
	},
} satisfies ExportedHandler<Env>;
