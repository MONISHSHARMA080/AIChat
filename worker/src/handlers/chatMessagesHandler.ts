import { getAgentByName } from "agents";
import { Effect } from "effect";
import { z } from "zod";
import { CloudflareEnv } from "../env.ts";
import { InternalError, InvalidArgumentError, NotFoundError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { logEvent } from "../logger.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

const getChatMessagesBodySchema = z.object({
	chatId: z.string().trim().min(1),
});

export function handleGetChatMessagesRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		const { chatId } = yield* parseJsonBody(request, getChatMessagesBodySchema);
		if (chatId.includes(":")) {
			return yield* new InvalidArgumentError({ message: "invalid chat id" });
		}
		const chatRepository = yield* ChatRepository;
		const chat = yield* chatRepository.getChatById(user.uid, chatId);
		if (!chat) {
			return yield* new NotFoundError({ message: "chat not found" });
		}
		const env = yield* CloudflareEnv;
		const response = yield* Effect.tryPromise({
			try: async () => {
				const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
				return agentStub.fetch(new Request("https://chat-agent/get-messages"));
			},
			catch: (error) => {
				logEvent("error", "chat_messages_fetch_failed", {
					uid: user.uid,
					chatId,
					error: error instanceof Error ? error.message : String(error),
				});
				return new InternalError({ message: "failed to load chat messages" });
			},
		});
		const headers = new Headers(response.headers);
		headers.set("Cache-Control", "private, no-store");
		return new Response(response.body, { status: response.status, headers });
	});
}
