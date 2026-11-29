import { getAgentByName } from "agents";
import { z } from "zod";
import { AppError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { getChatById } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

const getChatMessagesBodySchema = z.object({
	chatId: z.string().trim().min(1),
});

export async function handleGetChatMessagesRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	const { chatId } = await parseJsonBody(request, getChatMessagesBodySchema);
	if (chatId.includes(":")) {
		throw new AppError("invalid-argument", "invalid chat id");
	}
	const chat = await getChatById(env.DB, user.uid, chatId);
	if (!chat) {
		throw new AppError("not-found", "chat not found");
	}
	const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
	const response = await agentStub.fetch(new Request("https://chat-agent/get-messages"));
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	return new Response(response.body, { status: response.status, headers });
}
