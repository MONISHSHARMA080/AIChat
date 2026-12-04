import { getAgentByName } from "agents";
import { Effect, Schema } from "effect";
import { WorkerEnv } from "../env.ts";
import { DependencyUnavailableError, InvalidArgumentError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

const GetChatMessagesBodySchema = Schema.Struct({
	chatId: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1))),
});

export function handleGetChatMessagesRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		const { chatId } = yield* parseJsonBody(request, GetChatMessagesBodySchema);
		if (chatId.includes(":")) {
			return yield* new InvalidArgumentError({ message: "invalid chat id" });
		}
		const chats = yield* ChatRepository;
		yield* chats.requireChatById(user.uid, chatId);

		const env = yield* WorkerEnv;
		const response = yield* Effect.tryPromise({
			try: async () => {
				const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
				return agentStub.fetch(new Request("https://chat-agent/get-messages"));
			},
			catch: (cause) =>
				new DependencyUnavailableError({ message: "chat agent unavailable", cause }),
		});
		const headers = new Headers(response.headers);
		headers.set("Cache-Control", "private, no-store");
		return new Response(response.body, { status: response.status, headers });
	});
}
