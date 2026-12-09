import { Effect } from "effect";
import { z } from "zod";
import { parseJsonBody } from "../http.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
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

export function handleListChatsRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		const { limit, cursor } = yield* parseJsonBody(request, listChatsBodySchema, {
			allowEmpty: true,
		});
		const chatRepository = yield* ChatRepository;
		const result = yield* chatRepository.listChats(user.uid, limit, cursor);
		return Response.json(result);
	});
}
