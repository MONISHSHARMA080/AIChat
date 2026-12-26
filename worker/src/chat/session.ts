import { getAgentByName } from "agents";
import { Context, Effect, Layer } from "effect";
import { CloudflareEnv } from "../platform/env.ts";
import { errorMessage, InternalError } from "../platform/errors.ts";

export class ChatSession extends Context.Service<
	ChatSession,
	{
		readonly fetch: (
			uid: string,
			chatId: string,
			request: Request,
			logEvent: string,
			failureMessage: string,
		) => Effect.Effect<Response, InternalError>;
	}
>()("aichat/chat/ChatSession") {
	static readonly layer = Layer.effect(
		ChatSession,
		Effect.gen(function* () {
			const env = yield* CloudflareEnv;

			const fetch = Effect.fn("ChatSession.fetch")(function* (
				uid: string,
				chatId: string,
				request: Request,
				logEvent: string,
				failureMessage: string,
			) {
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

			return ChatSession.of({ fetch });
		}),
	);
}
