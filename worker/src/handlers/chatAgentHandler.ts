import { getAgentByName } from "agents";
import { AppError } from "../errors.ts";
import { getChatById } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export async function handleChatAgentRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
		throw new AppError("invalid-argument", "websocket upgrade required");
	}

	const rawChatId = request.headers.get("X-Chat-Id");
	let chatId: string;

	if (rawChatId === null) {
		chatId = crypto.randomUUID();
	} else {
		chatId = rawChatId.trim();
		if (!chatId || chatId.includes(":")) {
			throw new AppError("invalid-argument", "invalid chat id");
		}
		const chat = await getChatById(env.DB, user.uid, chatId);
		if (!chat) {
			throw new AppError("not-found", "chat not found");
		}
	}

	const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
	return agentStub.fetch(request);
}
