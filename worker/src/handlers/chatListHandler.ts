import { Effect, Schema } from "effect";
import { parseJsonBody } from "../http.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import type { AuthUser } from "../types/auth.ts";

const DEFAULT_CHAT_LIST_LIMIT = 20;
const MAX_CHAT_LIST_LIMIT = 50;

const CursorSchema = Schema.Struct({
	updatedAt: Schema.Number.pipe(
		Schema.check(Schema.isInt()),
		Schema.check(Schema.isGreaterThanOrEqualTo(0)),
	),
	id: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1))),
});

const ListChatsBodySchema = Schema.Struct({
	limit: Schema.optionalKey(
		Schema.Number.pipe(
			Schema.check(Schema.isInt()),
			Schema.check(Schema.isGreaterThanOrEqualTo(1)),
			Schema.check(Schema.isLessThanOrEqualTo(MAX_CHAT_LIST_LIMIT)),
		),
	),
	cursor: Schema.optionalKey(Schema.NullishOr(CursorSchema)),
});

export function handleListChatsRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		const body = yield* parseJsonBody(request, ListChatsBodySchema, { allowEmpty: true });
		const chats = yield* ChatRepository;
		return Response.json(
			yield* chats.listChats(user.uid, body.limit ?? DEFAULT_CHAT_LIST_LIMIT, body.cursor ?? null),
		);
	});
}
