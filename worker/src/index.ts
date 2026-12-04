import { Cause, Effect } from "effect";
import { type AppError, MethodNotAllowedError, NotFoundError, toErrorResponse } from "./errors.ts";
import { handleSyncUserRequest } from "./handlers/authHandler.ts";
import { handleChatAgentRequest } from "./handlers/chatAgentHandler.ts";
import { handleListChatsRequest } from "./handlers/chatListHandler.ts";
import { handleGetChatMessagesRequest } from "./handlers/chatMessagesHandler.ts";
import { handleDownloadFileRequest, handleUploadFileRequest } from "./handlers/filesHandler.ts";
import { handleListModelsRequest } from "./handlers/modelsHandler.ts";
import { handleGetUsageRequest } from "./handlers/usageHandler.ts";
import { FirebaseAuth } from "./middleware/firebaseAuth.ts";
import { makeWorkerLayer } from "./runtime.ts";

export { ChatAgent } from "./agents/chatAgent.ts";

function assertMethod(
	request: Request,
	method: string,
): Effect.Effect<void, MethodNotAllowedError> {
	if (request.method !== method) {
		return Effect.fail(new MethodNotAllowedError({ message: "method not allowed" }));
	}
	return Effect.void;
}

function routeRequest(request: Request) {
	return Effect.gen(function* () {
		const rawPathname = new URL(request.url).pathname;
		const pathname =
			rawPathname.length > 1 && rawPathname.endsWith("/") ? rawPathname.slice(0, -1) : rawPathname;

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
				return yield* handleListModelsRequest;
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
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		const program = routeRequest(request).pipe(
			Effect.catch((error: AppError) => {
				const response = toErrorResponse(error);
				if (error._tag === "DatabaseError" || error._tag === "StorageError") {
					return Effect.logError("internal_worker_error", {
						tag: error._tag,
						message: error.message,
						...(error.cause !== undefined
							? { cause: error.cause instanceof Error ? error.cause.message : error.cause }
							: {}),
					}).pipe(Effect.as(response));
				}
				return Effect.succeed(response);
			}),
			Effect.catchCause((cause) =>
				Effect.logError("unhandled_worker_error", {
					error: Cause.pretty(cause),
				}).pipe(
					Effect.as(
						Response.json(
							{ error: { code: "internal", message: "internal server error" } },
							{ status: 500 },
						),
					),
				),
			),
			Effect.provide(makeWorkerLayer(env, ctx)),
		);
		return Effect.runPromise(program);
	},
} satisfies ExportedHandler<Env>;
