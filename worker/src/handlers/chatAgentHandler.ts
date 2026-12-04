import { getAgentByName } from "agents";
import { Effect } from "effect";
import { WorkerEnv } from "../env.ts";
import { DependencyUnavailableError, InvalidArgumentError } from "../errors.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleChatAgentRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
			return yield* new InvalidArgumentError({ message: "websocket upgrade required" });
		}

		const rawChatId = request.headers.get("X-Chat-Id");
		let chatId: string;

		if (rawChatId === null) {
			chatId = crypto.randomUUID();
		} else {
			chatId = rawChatId.trim();
			if (!chatId || chatId.includes(":")) {
				return yield* new InvalidArgumentError({ message: "invalid chat id" });
			}
			const chats = yield* ChatRepository;
			yield* chats.requireChatById(user.uid, chatId);
		}

		const env = yield* WorkerEnv;
		return yield* Effect.tryPromise({
			try: async () => {
				const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
				return agentStub.fetch(request);
			},
			catch: (cause) =>
				new DependencyUnavailableError({ message: "chat agent unavailable", cause }),
		});
	});
}
