import { Effect, Option, Schema } from "effect";
import type { AuthUser } from "../auth/firebase.ts";
import { InvalidArgumentError, NotFoundError } from "../platform/errors.ts";
import { parseJsonBody } from "../platform/http.ts";
import { ChatRepository, chatCursorSchema, chatIdSchema } from "./repository.ts";
import { ChatSession } from "./session.ts";

const DEFAULT_CHAT_LIST_LIMIT = 20;
const MAX_CHAT_LIST_LIMIT = 50;

const decodeChatId = Schema.decodeUnknownEffect(chatIdSchema);

const listChatsBodySchema = Schema.Struct({
	limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_CHAT_LIST_LIMIT })).pipe(
		Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_LIST_LIMIT)),
	),
	cursor: Schema.NullOr(chatCursorSchema).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});

const listChatMessagesBodySchema = Schema.Struct({
	chatId: chatIdSchema,
});

export const handleChatAgentRequest = Effect.fn("handleChatAgentRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
		return yield* new InvalidArgumentError({ message: "websocket upgrade required" });
	}

	const chats = yield* ChatRepository;
	const sessions = yield* ChatSession;
	const chatId = yield* Option.match(Option.fromNullishOr(request.headers.get("X-Chat-Id")), {
		onNone: () => Effect.sync(() => crypto.randomUUID()),
		onSome: (rawChatId) =>
			Effect.gen(function* () {
				const decoded = yield* decodeChatId(rawChatId).pipe(
					Effect.mapError(() => new InvalidArgumentError({ message: "invalid chat id" })),
				);
				const chat = yield* chats.getChatById(user.uid, decoded);
				if (Option.isNone(chat)) {
					return yield* new NotFoundError({ message: "chat not found" });
				}
				return decoded;
			}),
	});

	return yield* sessions.fetch(
		user.uid,
		chatId,
		request,
		"chat_agent_connect_failed",
		"failed to connect to chat agent",
	);
});

export const handleListChatsRequest = Effect.fn("handleListChatsRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const chats = yield* ChatRepository;
	const { limit, cursor } = yield* parseJsonBody(request, listChatsBodySchema, {
		allowEmpty: true,
	});
	const result = yield* chats.listChats(user.uid, limit, Option.fromNullishOr(cursor));
	return Response.json(result);
});

export const handleListChatMessagesRequest = Effect.fn("handleListChatMessagesRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const chats = yield* ChatRepository;
	const sessions = yield* ChatSession;
	const { chatId } = yield* parseJsonBody(request, listChatMessagesBodySchema);
	const chat = yield* chats.getChatById(user.uid, chatId);
	if (Option.isNone(chat)) {
		return yield* new NotFoundError({ message: "chat not found" });
	}
	const response = yield* sessions.fetch(
		user.uid,
		chatId,
		new Request("https://chat-agent/get-messages"),
		"chat_messages_fetch_failed",
		"failed to load chat messages",
	);
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	return new Response(response.body, { status: response.status, headers });
});
