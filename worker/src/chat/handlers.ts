import { getAgentByName } from "agents";
import { Effect, Schema } from "effect";
import type { AuthUser } from "../auth/firebase.ts";
import { CloudflareEnv } from "../platform/env.ts";
import {
	errorMessage,
	InternalError,
	InvalidArgumentError,
	NotFoundError,
} from "../platform/errors.ts";
import { parseJsonBody } from "../platform/http.ts";
import { getChatById, listChats } from "./repository.ts";

const DEFAULT_CHAT_LIST_LIMIT = 20;
const MAX_CHAT_LIST_LIMIT = 50;

const chatIdSchema = Schema.Trim.check(
	Schema.isMinLength(1),
	Schema.makeFilter((value) => !value.includes(":"), {
		title: "chatId",
		description: "chat id must not contain ':'",
	}),
);

const decodeChatId = Schema.decodeUnknownEffect(chatIdSchema);

const chatCursorSchema = Schema.Struct({
	updatedAt: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
	id: Schema.Trim.check(Schema.isMinLength(1)),
});

const listChatsBodySchema = Schema.Struct({
	limit: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: MAX_CHAT_LIST_LIMIT })).pipe(
		Schema.withDecodingDefault(Effect.succeed(DEFAULT_CHAT_LIST_LIMIT)),
	),
	cursor: Schema.NullOr(chatCursorSchema).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
});

const listChatMessagesBodySchema = Schema.Struct({
	chatId: chatIdSchema,
});

const fetchChatSession = Effect.fnUntraced(function* (
	uid: string,
	chatId: string,
	request: Request,
	logEvent: string,
	failureMessage: string,
) {
	const env = yield* CloudflareEnv;
	return yield* Effect.tryPromise({
		try: async () => {
			const sessionStub = await getAgentByName(env.CHAT_AGENT, `${uid}:${chatId}`);
			return sessionStub.fetch(request);
		},
		catch: errorMessage,
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError(logEvent).pipe(Effect.annotateLogs({ uid, chatId, error })),
		),
		Effect.mapError(() => new InternalError({ message: failureMessage })),
	);
});

export const handleChatAgentRequest = Effect.fn("handleChatAgentRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
		return yield* new InvalidArgumentError({ message: "websocket upgrade required" });
	}

	const rawChatId = request.headers.get("X-Chat-Id");
	let chatId: string;

	if (rawChatId === null) {
		chatId = crypto.randomUUID();
	} else {
		chatId = yield* decodeChatId(rawChatId).pipe(
			Effect.mapError(() => new InvalidArgumentError({ message: "invalid chat id" })),
		);
		const chat = yield* getChatById(user.uid, chatId);
		if (!chat) {
			return yield* new NotFoundError({ message: "chat not found" });
		}
	}

	return yield* fetchChatSession(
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
	const { limit, cursor } = yield* parseJsonBody(request, listChatsBodySchema, {
		allowEmpty: true,
	});
	const result = yield* listChats(user.uid, limit, cursor);
	return Response.json(result);
});

export const handleListChatMessagesRequest = Effect.fn("handleListChatMessagesRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const { chatId } = yield* parseJsonBody(request, listChatMessagesBodySchema);
	const chat = yield* getChatById(user.uid, chatId);
	if (!chat) {
		return yield* new NotFoundError({ message: "chat not found" });
	}
	const response = yield* fetchChatSession(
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
