import {
	AIChatAgent,
	type ChatResponseResult,
	type OnChatMessageOptions,
} from "@cloudflare/ai-chat";
import type { Connection } from "agents";
import {
	convertToModelMessages,
	createGateway,
	createUIMessageStreamResponse,
	isFileUIPart,
	isStepCount,
	isTextUIPart,
	pruneMessages,
	streamText,
	toUIMessageStream,
	type GenerateTextOnEndCallback,
	type UIMessage,
} from "ai";
import { Effect, Schema } from "effect";
import { getBillingConfig, requireEnvValue, WorkerEnv } from "../env.ts";
import { InvalidArgumentError } from "../errors.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import { makeAgentRuntime } from "../runtime.ts";
import { BillingService, extractStepCostUsd } from "../services/billingService.ts";
import { ChatMediaService, extractFileIdFromUrl } from "../services/chatMediaService.ts";
import type { FileRow } from "../types/chat.ts";
import { createChatTools } from "./tools.ts";

const AGENT_INSTRUCTIONS =
	"You are a concise, helpful AI assistant. You have tools to inspect chat files and create downloadable text files. Use tools only when they genuinely help answer the user's request.";

const ReasoningSchema = Schema.Literals([
	"provider-default",
	"none",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);

const ChatRequestBodySchema = Schema.Struct({
	model: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1))),
	reasoning: Schema.optionalKey(Schema.NullishOr(ReasoningSchema)),
});

type ReasoningLevel = Schema.Schema.Type<typeof ReasoningSchema>;

interface BillingPayload {
	gatewayCostUsd: number;
	idempotencyKey: string;
}

interface ActiveTurn {
	requestId: string;
	modelId: string;
	title: string;
	attachedFileIds: string[];
	generatedFiles: FileRow[];
	costUsd: number;
}

function getMessageText(message: UIMessage): string {
	return message.parts
		.filter(isTextUIPart)
		.map((part) => part.text)
		.join("");
}

export class ChatAgent extends AIChatAgent<Env> {
	private activeTurn: ActiveTurn | null = null;
	private readonly runtime = makeAgentRuntime(this.env);

	private get identity(): { uid: string; chatId: string } {
		const [uid, chatId] = this.name.split(":");
		return { uid, chatId };
	}

	override validateStateChange(_nextState: unknown, source: Connection | "server"): void {
		if (source !== "server") {
			throw new Error("client state updates are not allowed");
		}
	}

	async deductTurnCoins(payload: BillingPayload): Promise<void> {
		const { uid } = this.identity;
		await this.runtime.runPromise(
			Effect.gen(function* () {
				const billing = yield* BillingService;
				yield* billing.deductCoins(uid, payload.gatewayCostUsd, payload.idempotencyKey);
			}),
		);
	}

	override async onChatMessage(
		_onFinish: GenerateTextOnEndCallback,
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const { uid, chatId } = this.identity;
		const messages = this.messages;

		const prepared = await this.runtime.runPromise(
			Effect.gen(function* () {
				const parsed = yield* Schema.decodeUnknownEffect(ChatRequestBodySchema)(
					options?.body ?? {},
				).pipe(Effect.mapError(() => new InvalidArgumentError({ message: "model is required" })));

				const env = yield* WorkerEnv;
				const billingConfig = yield* getBillingConfig(env);
				const gatewayApiKey = yield* requireEnvValue(env.AI_GATEWAY_API_KEY, "AI_GATEWAY_API_KEY");
				const billing = yield* BillingService;
				const coinBalance = yield* billing.requireActiveCoins(uid);

				const latestUserMessage = messages.findLast((message) => message.role === "user");
				const attachedFileIds = [
					...new Set(
						(latestUserMessage?.parts ?? [])
							.filter(isFileUIPart)
							.map((part) => extractFileIdFromUrl(part.url))
							.filter((id): id is string => id !== null),
					),
				];

				const userText = latestUserMessage ? getMessageText(latestUserMessage) : "";
				const firstLine = userText
					.split("\n")
					.map((line) => line.trim())
					.find((line) => line.length > 0);
				const turn: ActiveTurn = {
					requestId: options?.requestId ?? crypto.randomUUID(),
					modelId: parsed.model,
					title: (firstLine || "New chat").slice(0, 48),
					attachedFileIds,
					generatedFiles: [],
					costUsd: 0,
				};

				const media = yield* ChatMediaService;
				const hydratedMessages = yield* media.hydrateModelMessages(messages, uid);

				return {
					turn,
					hydratedMessages,
					gatewayApiKey,
					availableBudgetUsd: coinBalance * billingConfig.usdPerCoin,
					reasoning: parsed.reasoning ?? undefined,
				};
			}),
		);

		return this.streamTurnResponse({
			uid,
			chatId,
			...prepared,
			abortSignal: options?.abortSignal,
		});
	}

	private async streamTurnResponse(params: {
		uid: string;
		chatId: string;
		turn: ActiveTurn;
		hydratedMessages: UIMessage[];
		gatewayApiKey: string;
		availableBudgetUsd: number;
		reasoning: ReasoningLevel | undefined;
		abortSignal?: AbortSignal;
	}): Promise<Response> {
		const tools = createChatTools({
			runtime: this.runtime,
			uid: params.uid,
			chatId: params.chatId,
			attachedFileIds: params.turn.attachedFileIds,
			generatedFiles: params.turn.generatedFiles,
		});
		const modelMessages = pruneMessages({
			messages: await convertToModelMessages(params.hydratedMessages, { tools }),
			reasoning: "before-last-message",
			toolCalls: "before-last-2-messages",
		});

		const result = streamText({
			model: createGateway({ apiKey: params.gatewayApiKey })(params.turn.modelId),
			instructions: `${AGENT_INSTRUCTIONS} Current UTC date: ${new Date().toISOString().slice(0, 10)}.`,
			messages: modelMessages,
			tools,
			timeout: { totalMs: 300_000, stepMs: 120_000, chunkMs: 30_000 },
			stopWhen: [isStepCount(6), () => params.turn.costUsd >= params.availableBudgetUsd],
			reasoning: params.reasoning,
			abortSignal: params.abortSignal,
			providerOptions: {
				gateway: { user: params.uid, tags: ["chat", "agent"] },
			},
			onStepEnd: (step) => {
				params.turn.costUsd += extractStepCostUsd(step);
			},
		});

		this.activeTurn = params.turn;
		return createUIMessageStreamResponse({
			stream: toUIMessageStream({
				stream: result.stream,
				tools,
				sendSources: true,
				onError: (error) => {
					this.runtime.runFork(
						Effect.logError("chat_stream_error", {
							uid: params.uid,
							chatId: params.chatId,
							error: error instanceof Error ? error.message : String(error),
						}),
					);
					return error instanceof Error ? error.message : "An error occurred.";
				},
			}),
		});
	}

	protected override async onChatResponse(result: ChatResponseResult): Promise<void> {
		const turn = this.activeTurn?.requestId === result.requestId ? this.activeTurn : null;
		this.activeTurn = null;
		if (!turn) {
			return;
		}

		const { uid, chatId } = this.identity;
		const queueDeduction = () =>
			this.queue(
				"deductTurnCoins",
				{ gatewayCostUsd: turn.costUsd, idempotencyKey: result.requestId },
				{ id: result.requestId, retry: { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 3000 } },
			);

		await this.runtime.runPromise(
			Effect.gen(function* () {
				if (turn.costUsd > 0) {
					yield* Effect.tryPromise({
						try: queueDeduction,
						catch: (cause) => cause,
					}).pipe(
						Effect.catch((cause) =>
							Effect.logError("billing_queue_failed", {
								uid,
								chatId,
								error: cause instanceof Error ? cause.message : String(cause),
							}),
						),
					);
				}

				const media = yield* ChatMediaService;
				if (result.status !== "completed") {
					yield* media.deleteFiles(turn.generatedFiles);
					return;
				}

				const preview =
					getMessageText(result.message).slice(0, 200) ||
					(turn.generatedFiles.length > 0 ? "[file]" : "");

				const chats = yield* ChatRepository;
				yield* chats
					.saveChatTurn({
						userId: uid,
						chatId,
						title: turn.title,
						modelId: turn.modelId,
						preview,
						at: Date.now(),
						attachedFileIds: turn.attachedFileIds,
						generatedFiles: turn.generatedFiles,
					})
					.pipe(
						Effect.catch((error) =>
							Effect.logError("chat_turn_save_failed", {
								uid,
								chatId,
								error:
									error.cause instanceof Error
										? error.cause.message
										: (error.cause ?? error.message),
							}).pipe(Effect.andThen(media.deleteFiles(turn.generatedFiles))),
						),
					);
			}),
		);
	}
}
