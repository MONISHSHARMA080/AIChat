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
import { Cause, Effect, Exit, Option } from "effect";
import { z } from "zod";
import { requireEnv } from "../env.ts";
import {
	InvalidArgumentError,
	ResourceExhaustedError,
	UnavailableError,
	type AppError,
} from "../errors.ts";
import { logEvent } from "../logger.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import { runAgentEffectExit } from "../runtime.ts";
import { BillingService, extractStepCostUsd } from "../services/billingService.ts";
import { ChatMediaService, extractFileIdFromUrl } from "../services/chatMediaService.ts";
import type { FileRow } from "../types/chat.ts";
import { createChatTools } from "./tools.ts";

const AGENT_INSTRUCTIONS =
	"You are a concise, helpful AI assistant. You have tools to inspect chat files and create downloadable text files. Use tools only when they genuinely help answer the user's request.";

const MAX_AGENT_STEPS = 25;

const chatRequestBodySchema = z.object({
	model: z.string().trim().min(1),
	reasoning: z
		.enum(["provider-default", "none", "minimal", "low", "medium", "high", "xhigh", "max"])
		.nullish()
		.transform((value) => value ?? undefined),
});

interface ActiveTurn {
	requestId: string;
	modelId: string;
	title: string;
	attachedFileIds: string[];
	generatedFiles: FileRow[];
	remainingCoins: number;
	stepIndex: number;
}

function getMessageText(message: UIMessage): string {
	return message.parts
		.filter(isTextUIPart)
		.map((part) => part.text)
		.join("");
}

function unwrapExitOrThrow<A>(exit: Exit.Exit<A, AppError>): A {
	if (Exit.isSuccess(exit)) {
		return exit.value;
	}
	const errorOption = Cause.findErrorOption(exit.cause);
	if (Option.isSome(errorOption)) {
		throw errorOption.value;
	}
	throw new Error(Cause.pretty(exit.cause));
}

export class ChatAgent extends AIChatAgent<Env> {
	private activeTurn: ActiveTurn | null = null;

	private get identity(): { uid: string; chatId: string } {
		const [uid, chatId] = this.name.split(":");
		return { uid, chatId };
	}

	override validateStateChange(_nextState: unknown, source: Connection | "server"): void {
		if (source !== "server") {
			throw new Error("client state updates are not allowed");
		}
	}

	override async onChatMessage(
		_onFinish: GenerateTextOnEndCallback,
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const { uid, chatId } = this.identity;
		const gatewayKey = this.env.AI_GATEWAY_API_KEY;
		const currentMessages = this.messages;
		const prepared = unwrapExitOrThrow(
			await runAgentEffectExit(
				Effect.gen(function* () {
					const parsedBody = chatRequestBodySchema.safeParse(options?.body ?? {});
					if (!parsedBody.success) {
						return yield* new InvalidArgumentError({ message: "model is required" });
					}
					const gatewayApiKey = yield* requireEnv(gatewayKey, "AI_GATEWAY_API_KEY");
					const billing = yield* BillingService;
					const coinBalance = yield* billing.getUserCoinBalance(uid);
					if (coinBalance <= 0) {
						return yield* new ResourceExhaustedError({ message: "insufficient credits" });
					}
					const mediaService = yield* ChatMediaService;
					const hydratedMessages = yield* mediaService.hydrateModelMessages(currentMessages, uid);
					return {
						model: parsedBody.data.model,
						reasoning: parsedBody.data.reasoning,
						gatewayApiKey,
						coinBalance,
						hydratedMessages,
					};
				}),
				this.env,
			),
		);

		const latestUserMessage = currentMessages.findLast((message) => message.role === "user");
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
			modelId: prepared.model,
			title: (firstLine || "New chat").slice(0, 48),
			attachedFileIds,
			generatedFiles: [],
			remainingCoins: prepared.coinBalance,
			stepIndex: 0,
		};

		return this.streamTurnResponse({
			uid,
			chatId,
			turn,
			gatewayApiKey: prepared.gatewayApiKey,
			hydratedMessages: prepared.hydratedMessages,
			reasoning: prepared.reasoning,
			abortSignal: options?.abortSignal,
		});
	}

	private async streamTurnResponse(params: {
		uid: string;
		chatId: string;
		turn: ActiveTurn;
		gatewayApiKey: string;
		hydratedMessages: UIMessage[];
		reasoning: z.infer<typeof chatRequestBodySchema>["reasoning"];
		abortSignal?: AbortSignal;
	}): Promise<Response> {
		const tools = createChatTools({
			env: this.env,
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

		const turnAbortController = new AbortController();
		if (params.abortSignal?.aborted) {
			turnAbortController.abort(params.abortSignal.reason);
		} else {
			params.abortSignal?.addEventListener(
				"abort",
				() => turnAbortController.abort(params.abortSignal?.reason),
				{ once: true },
			);
		}

		const result = streamText({
			model: createGateway({ apiKey: params.gatewayApiKey })(params.turn.modelId),
			instructions: `${AGENT_INSTRUCTIONS} Current UTC date: ${new Date().toISOString().slice(0, 10)}.`,
			messages: modelMessages,
			tools,
			timeout: { totalMs: 300_000, stepMs: 120_000, chunkMs: 30_000 },
			stopWhen: [
				isStepCount(MAX_AGENT_STEPS),
				() => turnAbortController.signal.aborted || params.turn.remainingCoins <= 0,
			],
			reasoning: params.reasoning,
			abortSignal: turnAbortController.signal,
			providerOptions: {
				gateway: { user: params.uid, tags: ["chat", "agent"] },
			},
			onStepEnd: async (step) => {
				await this.handleStepBilling(
					params.uid,
					params.chatId,
					params.turn,
					step,
					turnAbortController,
				);
			},
		});

		this.activeTurn = params.turn;
		return createUIMessageStreamResponse({
			stream: toUIMessageStream({
				stream: result.stream,
				tools,
				sendSources: true,
				onError: (error) => {
					logEvent("error", "chat_stream_error", {
						uid: params.uid,
						chatId: params.chatId,
						error: error instanceof Error ? error.message : String(error),
					});
					return error instanceof Error ? error.message : "An error occurred.";
				},
			}),
		});
	}

	private async handleStepBilling(
		uid: string,
		chatId: string,
		turn: ActiveTurn,
		step: { providerMetadata?: unknown; finishReason?: string },
		turnAbortController: AbortController,
	): Promise<void> {
		if (turnAbortController.signal.aborted) {
			return;
		}
		turn.stepIndex += 1;
		const stepCostUsd = extractStepCostUsd(step);
		if (stepCostUsd <= 0) {
			return;
		}

		const idempotencyKey = `${turn.requestId}:step:${turn.stepIndex}`;
		const exit = await runAgentEffectExit(
			Effect.gen(function* () {
				const billing = yield* BillingService;
				return yield* billing.deductCoins(uid, stepCostUsd, idempotencyKey);
			}),
			this.env,
		);

		if (Exit.isFailure(exit)) {
			const errorOption = Cause.findErrorOption(exit.cause);
			const billingError = Option.isSome(errorOption)
				? errorOption.value
				: new UnavailableError({ message: "billing deduction failed" });
			logEvent("error", "chat_step_billing_failed", {
				uid,
				chatId,
				stepIndex: turn.stepIndex,
				error: billingError.message,
			});
			turnAbortController.abort(billingError);
			return;
		}

		const { chargedCoins, remainingBalance } = exit.value;
		turn.remainingCoins =
			remainingBalance !== null
				? remainingBalance
				: Math.max(0, turn.remainingCoins - chargedCoins);

		if (turn.remainingCoins <= 0 && step.finishReason === "tool-calls") {
			turnAbortController.abort(new ResourceExhaustedError({ message: "insufficient credits" }));
		}
	}

	protected override async onChatResponse(result: ChatResponseResult): Promise<void> {
		const turn = this.activeTurn?.requestId === result.requestId ? this.activeTurn : null;
		this.activeTurn = null;
		if (!turn) {
			return;
		}

		const { uid, chatId } = this.identity;
		if (result.status !== "completed") {
			await runAgentEffectExit(
				Effect.gen(function* () {
					const mediaService = yield* ChatMediaService;
					yield* mediaService.deleteFiles(turn.generatedFiles);
				}),
				this.env,
			);
			return;
		}

		const preview =
			getMessageText(result.message).slice(0, 200) ||
			(turn.generatedFiles.length > 0 ? "[file]" : "");

		const saveExit = await runAgentEffectExit(
			Effect.gen(function* () {
				const chatRepository = yield* ChatRepository;
				yield* chatRepository.saveChatTurn({
					userId: uid,
					chatId,
					title: turn.title,
					modelId: turn.modelId,
					preview,
					at: Date.now(),
					attachedFileIds: turn.attachedFileIds,
					generatedFiles: turn.generatedFiles,
				});
			}),
			this.env,
		);

		if (Exit.isFailure(saveExit)) {
			logEvent("error", "chat_turn_save_failed", {
				uid,
				chatId,
				error: Cause.pretty(saveExit.cause),
			});
			await runAgentEffectExit(
				Effect.gen(function* () {
					const mediaService = yield* ChatMediaService;
					yield* mediaService.deleteFiles(turn.generatedFiles);
				}),
				this.env,
			);
		}
	}
}
