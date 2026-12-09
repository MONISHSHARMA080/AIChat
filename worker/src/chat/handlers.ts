import { getAgentByName } from "agents";
import { Effect, Schema } from "effect";
import type { AuthUser } from "../auth/firebase.ts";
import { CloudflareEnv } from "../platform/env.ts";
import { InternalError, InvalidArgumentError, NotFoundError } from "../platform/errors.ts";
import { parseJsonBody } from "../platform/http.ts";
import { getChatById, listChats } from "./repository.ts";

const DEFAULT_CHAT_LIST_LIMIT = 20;
const MAX_CHAT_LIST_LIMIT = 50;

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

const getChatMessagesBodySchema = Schema.Struct({
	chatId: Schema.Trim.check(Schema.isMinLength(1)),
});

export const handleChatAgentRequest = Effect.fn("handleChatAgentRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
		return yield* new InvalidArgumentError({ message: "websocket upgrade required" });
	}

	const env = yield* CloudflareEnv;
	const rawChatId = request.headers.get("X-Chat-Id");
	let chatId: string;

	if (rawChatId === null) {
		chatId = crypto.randomUUID();
	} else {
		chatId = rawChatId.trim();
		if (!chatId || chatId.includes(":")) {
			return yield* new InvalidArgumentError({ message: "invalid chat id" });
		}
		const chat = yield* getChatById(user.uid, chatId);
		if (!chat) {
			return yield* new NotFoundError({ message: "chat not found" });
		}
	}

	return yield* Effect.tryPromise({
		try: async () => {
			const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
			return agentStub.fetch(request);
		},
		catch: (error) => (error instanceof Error ? error.message : String(error)),
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("chat_agent_connect_failed").pipe(
				Effect.annotateLogs({ uid: user.uid, chatId, error }),
			),
		),
		Effect.mapError(() => new InternalError({ message: "failed to connect to chat agent" })),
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

export const handleGetChatMessagesRequest = Effect.fn("handleGetChatMessagesRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const { chatId } = yield* parseJsonBody(request, getChatMessagesBodySchema);
	if (chatId.includes(":")) {
		return yield* new InvalidArgumentError({ message: "invalid chat id" });
	}
	const chat = yield* getChatById(user.uid, chatId);
	if (!chat) {
		return yield* new NotFoundError({ message: "chat not found" });
	}
	const env = yield* CloudflareEnv;
	const response = yield* Effect.tryPromise({
		try: async () => {
			const agentStub = await getAgentByName(env.CHAT_AGENT, `${user.uid}:${chatId}`);
			return agentStub.fetch(new Request("https://chat-agent/get-messages"));
		},
		catch: (error) => (error instanceof Error ? error.message : String(error)),
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("chat_messages_fetch_failed").pipe(
				Effect.annotateLogs({ uid: user.uid, chatId, error }),
			),
		),
		Effect.mapError(() => new InternalError({ message: "failed to load chat messages" })),
	);
	const headers = new Headers(response.headers);
	headers.set("Cache-Control", "private, no-store");
	return new Response(response.body, { status: response.status, headers });
});
