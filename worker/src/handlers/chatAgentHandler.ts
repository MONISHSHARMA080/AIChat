import { getAgentByName } from "agents";
import { Effect } from "effect";
import { CloudflareEnv } from "../env.ts";
import { InternalError, InvalidArgumentError, NotFoundError } from "../errors.ts";
import { logEvent } from "../logger.ts";
import { getChatById } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleChatAgentRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return yield* new InvalidArgumentError({ message: "websocket upgrade required" });
		}

		const env = yield* CloudflareEnv;
		const rawChatId = request.headers.get("X-Chat-Id");
		let chatId: string;

		if (rawChatId === null) {
			chatId = crypto.randomUUID();
		} else {
			chatId = rawChatId.trim();
			if (!chatId || chatId.includes(":")) {
				return yield* new InvalidArgumentError({ message: "invalid chat id" });
			}
			const chat = yield* getChatById(user.uid, chatId);
			if (!chat) {
				return yield* new NotFoundError({ message: "chat not found" });
			}
		}

		return yield* Effect.tryPromise({
			try: async () => {
				const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
				return agentStub.fetch(request);
			},
			catch: (error) => {
				logEvent("error", "chat_agent_connect_failed", {
					uid: user.uid,
					chatId,
					error: error instanceof Error ? error.message : String(error),
				});
				return new InternalError({ message: "failed to connect to chat agent" });
			},
		});
	});
}
