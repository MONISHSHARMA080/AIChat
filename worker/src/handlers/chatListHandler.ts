import { z } from "zod";
import { parseJsonBody } from "../http.ts";
import { listChats } from "../repositories/chatRepository.ts";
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
