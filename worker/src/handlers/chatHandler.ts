import { getAgentByName } from "agents";
import { z } from "zod";
import { AppError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { getChatById, listChats } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

const DEFAULT_CHAT_LIST_LIMIT = 20;
const MAX_CHAT_LIST_LIMIT = 50;

const listChatsBodySchema = z.object({
	limit: z.number().int().min(1).max(MAX_CHAT_LIST_LIMIT).default(DEFAULT_CHAT_LIST_LIMIT),
	cursor: z
		.object({
			updatedAt: z.number().int().nonnegative(),
			id: z.string().trim().min(1),
		})
		.nullish()
		.default(null),
});

const getChatMessagesBodySchema = z.object({
	chatId: z.string().trim().min(1),
});

async function resolveOwnedChatAgent(env: Env, uid: string, rawChatId: string) {
	const chatId = rawChatId.trim();
	if (!chatId || chatId.includes(":")) {
		throw new AppError("invalid-argument", "invalid chat id");
	}
	const chat = await getChatById(env.DB, uid, chatId);
	if (!chat) {
		throw new AppError("not-found", "chat not found");
	}
	return getAgentByName(env.CHAT_AGENT, `${uid}:${chatId}`);
}

export async function handleChatAgentRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
		throw new AppError("invalid-argument", "websocket upgrade required");
	}

	const rawChatId = request.headers.get("X-Chat-Id");
	const agentStub =
		rawChatId === null
			? await getAgentByName(env.CHAT_AGENT, `${user.uid}:${crypto.randomUUID()}`)
			: await resolveOwnedChatAgent(env, user.uid, rawChatId);
	return agentStub.fetch(request);
}

export async function handleListChatsRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	const { limit, cursor } = await parseJsonBody(request, listChatsBodySchema, {
		allowEmpty: true,
	});
	return Response.json(await listChats(env.DB, user.uid, limit, cursor));
}

export async function handleGetChatMessagesRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	const { chatId } = await parseJsonBody(request, getChatMessagesBodySchema);
	const agentStub = await resolveOwnedChatAgent(env, user.uid, chatId);
	const response = await agentStub.fetch(new Request("https://chat-agent/get-messages"));
	if (!response.ok) {
		await response.body?.cancel();
		throw new AppError("unavailable", "could not load chat messages");
	}
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	return new Response(response.body, { status: response.status, headers });
}
