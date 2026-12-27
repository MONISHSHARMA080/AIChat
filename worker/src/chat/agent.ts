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
	type GenerateTextStepEndEvent,
	type ToolSet,
	type UIMessage,
	type UIMessageChunk,
} from "ai";
import { Cause, DateTime, Effect, Exit, ManagedRuntime, Option, Predicate, Schema } from "effect";
import { UserRepository } from "../auth/users.ts";
import { Billing, extractStepCostUsd } from "../billing/revenuecat.ts";
import { extractFileIdFromUrl, FileStorage, type FileRow } from "../files/storage.ts";
import { makeAppLayer, type AppServices } from "../layers.ts";
import { loadTurnMcpTools } from "../mcp/client.ts";
import { ModelCatalogService } from "../models/catalog.ts";
import { requireEnv } from "../platform/env.ts";
import {
	errorMessage,
	InvalidArgumentError,
	isAppError,
	ResourceExhaustedError,
	UnauthenticatedError,
	UnavailableError,
	type AppError,
} from "../platform/errors.ts";
import { unwrapAgentExit } from "../platform/runtime.ts";
import { ChatRepository } from "./repository.ts";
import { createChatTools } from "./tools.ts";

const AGENT_INSTRUCTIONS =
	"You are a concise, helpful AI assistant. You have tools to inspect chat files, create downloadable text files, and execute Linux bash commands in an isolated sandbox (default working directory is a per-chat folder under /workspace, with bash, Python 3, Node.js, Bun, git, curl, and jq), and you may also have tools from user-connected MCP servers. Use tools only when they genuinely help answer the user's request.";

const MAX_AGENT_STEPS = 25;

const reasoningLevelSchema = Schema.Literals([
	"provider-default",
	"none",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);

const chatRequestBodySchema = Schema.Struct({
	model: Schema.Trim.check(Schema.isMinLength(1)),
	reasoning: Schema.optional(Schema.NullOr(reasoningLevelSchema)),
});

const decodeChatRequestBody = Schema.decodeUnknownEffect(chatRequestBodySchema);

type ReasoningLevel = (typeof reasoningLevelSchema)["Type"];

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
	remainingCoins: number;
	stepIndex: number;
	billingError: AppError | null;
	cleanupAbortListener: () => void;
	closeMcpClients: () => Promise<void>;
}

function getMessageText(message: UIMessage): string {
	return message.parts
		.filter(isTextUIPart)
		.map((part) => part.text)
		.join("");
}

function createBillingErrorTransform(
	turn: ActiveTurn,
): TransformStream<UIMessageChunk, UIMessageChunk> {
	let emittedBillingError = false;
	return new TransformStream<UIMessageChunk, UIMessageChunk>({
		transform(chunk, controller) {
			if (chunk.type === "abort" && turn.billingError && !emittedBillingError) {
				emittedBillingError = true;
				controller.enqueue({
					type: "error",
					errorText: turn.billingError.message,
				});
				return;
			}
			controller.enqueue(chunk);
		},
		flush(controller) {
			if (turn.billingError && !emittedBillingError) {
				emittedBillingError = true;
				controller.enqueue({
					type: "error",
					errorText: turn.billingError.message,
				});
			}
		},
	});
}

const prepareChatTurn = Effect.fn("ChatAgent.prepareTurn")(function* (
	uid: string,
	body: unknown,
	currentMessages: readonly UIMessage[],
) {
	const users = yield* UserRepository;
	if (yield* users.isDeleted(uid)) {
		return yield* new UnauthenticatedError({ message: "account deleted" });
	}
	const parsedBody = yield* decodeChatRequestBody(body).pipe(
		Effect.mapError((error) => new InvalidArgumentError({ message: error.message })),
	);
	const modelCatalog = yield* ModelCatalogService;
	const catalog = yield* modelCatalog.fetchModelCatalog;
	const selectedModel = catalog.models.find((entry) => entry.id === parsedBody.model);
	if (!selectedModel) {
		return yield* new InvalidArgumentError({ message: "unsupported model" });
	}
	const requestedReasoning = parsedBody.reasoning ?? undefined;
	if (
		requestedReasoning &&
		requestedReasoning !== "provider-default" &&
		!selectedModel.reasoning.includes(requestedReasoning)
	) {
		return yield* new InvalidArgumentError({ message: "unsupported reasoning level" });
	}
	const gatewayApiKey = yield* requireEnv("AI_GATEWAY_API_KEY");
	const billing = yield* Billing;
	const coinBalance = (yield* billing.getUserUsage(uid)).balance;
	if (coinBalance <= 0) {
		return yield* new ResourceExhaustedError({ message: "insufficient credits" });
	}
	const files = yield* FileStorage;
	const hydratedMessages = yield* files.hydrateModelMessages(currentMessages, uid);
	const utcDate = DateTime.formatIsoDateUtc(yield* DateTime.now);
	return {
		model: selectedModel.id,
		reasoning: requestedReasoning,
		gatewayApiKey,
		coinBalance,
		hydratedMessages,
		utcDate,
	};
});

export class ChatAgent extends AIChatAgent<Env> {
	private activeTurns = new Map<string, ActiveTurn>();
	private agentRuntime?: ManagedRuntime.ManagedRuntime<AppServices, never>;

	private get runtime() {
		if (!this.agentRuntime) {
			this.agentRuntime = ManagedRuntime.make(makeAppLayer(this.env, this.ctx));
		}
		return this.agentRuntime;
	}

	private get identity(): { uid: string; chatId: string } {
		const [uid = "", chatId = ""] = this.name.split(":");
		return { uid, chatId };
	}

	private async runEffect<A>(effect: Effect.Effect<A, AppError, AppServices>): Promise<A> {
		const exit = await this.runtime.runPromiseExit(effect);
		return unwrapAgentExit(exit);
	}

	override validateStateChange(_nextState: unknown, source: Connection | "server"): void {
		if (source !== "server") {
			throw new Error("client state updates are not allowed");
		}
	}

	async deductTurnCoins(payload: BillingPayload): Promise<void> {
		const { uid } = this.identity;
		await this.runEffect(
			Billing.use((billing) =>
				billing.deductCoins(uid, payload.gatewayCostUsd, payload.idempotencyKey),
			).pipe(
				Effect.catchTag("ResourceExhaustedError", () => Effect.void),
				Effect.asVoid,
			),
		);
	}

	override async onChatMessage(
		_onFinish: GenerateTextOnEndCallback,
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const { uid, chatId } = this.identity;
		const currentMessages = this.messages;
		let closeMcpOnFailure: (() => Promise<void>) | null = null;
		const [prepared, mcpSession] = await this.runEffect(
			Effect.all(
				[
					prepareChatTurn(uid, options?.body ?? {}, currentMessages),
					loadTurnMcpTools(uid).pipe(
						Effect.tap((session) =>
							Effect.sync(() => {
								closeMcpOnFailure = session.close;
							}),
						),
					),
				],
				{ concurrency: "unbounded" },
			).pipe(
				Effect.onError(() => Effect.promise(() => closeMcpOnFailure?.() ?? Promise.resolve())),
			),
		);

		const latestUserMessage = currentMessages.findLast((message) => message.role === "user");
		const attachedFileIds = [
			...new Set(
				(latestUserMessage?.parts ?? [])
					.filter(isFileUIPart)
					.map((part) => extractFileIdFromUrl(part.url))
					.filter(Predicate.isNotNull),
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
			billingError: null,
			cleanupAbortListener: () => {},
			closeMcpClients: mcpSession.close,
		};

		try {
			return await this.streamTurnResponse({
				uid,
				chatId,
				turn,
				mcpTools: mcpSession.tools,
				gatewayApiKey: prepared.gatewayApiKey,
				hydratedMessages: prepared.hydratedMessages,
				reasoning: prepared.reasoning,
				utcDate: prepared.utcDate,
				abortSignal: options?.abortSignal,
			});
		} catch (error) {
			this.activeTurns.delete(turn.requestId);
			turn.cleanupAbortListener();
			await turn.closeMcpClients();
			throw error;
		}
	}

	private async streamTurnResponse(params: {
		uid: string;
		chatId: string;
		turn: ActiveTurn;
		mcpTools: ToolSet;
		gatewayApiKey: string;
		hydratedMessages: UIMessage[];
		reasoning: ReasoningLevel | undefined;
		utcDate: string;
		abortSignal?: AbortSignal;
	}): Promise<Response> {
		const builtinTools = createChatTools({
			uid: params.uid,
			chatId: params.chatId,
			attachedFileIds: params.turn.attachedFileIds,
			generatedFiles: params.turn.generatedFiles,
			runEffect: (effect) => this.runEffect(effect),
		});
		const tools: ToolSet = { ...params.mcpTools, ...builtinTools };
		const modelMessages = pruneMessages({
			messages: await convertToModelMessages(params.hydratedMessages, { tools }),
			reasoning: "before-last-message",
			toolCalls: "before-last-2-messages",
		});

		const turnAbortController = new AbortController();
		const onExternalAbort = () => turnAbortController.abort(params.abortSignal?.reason);
		if (params.abortSignal?.aborted) {
			turnAbortController.abort(params.abortSignal.reason);
		} else if (params.abortSignal) {
			params.abortSignal.addEventListener("abort", onExternalAbort, { once: true });
			params.turn.cleanupAbortListener = () => {
				params.abortSignal?.removeEventListener("abort", onExternalAbort);
			};
		}

		const result = streamText({
			model: createGateway({ apiKey: params.gatewayApiKey })(params.turn.modelId),
			instructions: `${AGENT_INSTRUCTIONS} Current UTC date: ${params.utcDate}.`,
			messages: modelMessages,
			tools,
			toolCallConcurrency: 1,
			timeout: { totalMs: 300_000, stepMs: 180_000, chunkMs: 30_000 },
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

		this.activeTurns.set(params.turn.requestId, params.turn);
		const stream = toUIMessageStream({
			stream: result.stream,
			tools,
			sendSources: true,
			onError: (error) => {
				this.runtime.runSync(
					Effect.logError("chat_stream_error").pipe(
						Effect.annotateLogs({
							uid: params.uid,
							chatId: params.chatId,
							error: errorMessage(error),
						}),
					),
				);
				return isAppError(error) ? error.message : "An error occurred.";
			},
		}).pipeThrough(createBillingErrorTransform(params.turn));
		return createUIMessageStreamResponse({ stream });
	}

	private async handleStepBilling(
		uid: string,
		chatId: string,
		turn: ActiveTurn,
		step: GenerateTextStepEndEvent<ToolSet>,
		turnAbortController: AbortController,
	): Promise<void> {
		if (turn.billingError !== null) {
			return;
		}
		turn.stepIndex += 1;
		const stepCostUsd = extractStepCostUsd(step);
		if (stepCostUsd <= 0) {
			return;
		}

		const idempotencyKey = `${turn.requestId}:step:${turn.stepIndex}`;
		const exit = await this.runtime.runPromiseExit(
			Billing.use((billing) => billing.deductCoins(uid, stepCostUsd, idempotencyKey)),
		);

		if (Exit.isFailure(exit)) {
			const errorOption = Cause.findErrorOption(exit.cause);
			const billingError: AppError = Option.isSome(errorOption)
				? errorOption.value
				: new UnavailableError({ message: "billing deduction failed" });
			turn.billingError = billingError;
			const enqueueBillingRetry = () =>
				this.queue(
					"deductTurnCoins",
					{ gatewayCostUsd: stepCostUsd, idempotencyKey },
					{
						id: idempotencyKey,
						retry: { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 3000 },
					},
				);
			await this.runtime.runPromiseExit(
				Effect.gen(function* () {
					yield* Effect.logError("chat_step_billing_failed").pipe(
						Effect.annotateLogs({
							uid,
							chatId,
							stepIndex: turn.stepIndex,
							error: billingError.message,
						}),
					);
					if (billingError._tag === "UnavailableError") {
						yield* Effect.tryPromise(enqueueBillingRetry).pipe(
							Effect.catch((queueError) =>
								Effect.logError("chat_step_billing_queue_failed").pipe(
									Effect.annotateLogs({
										uid,
										chatId,
										stepIndex: turn.stepIndex,
										error: errorMessage(queueError),
									}),
								),
							),
						);
					}
				}),
			);
			turnAbortController.abort(billingError);
			return;
		}

		const { chargedCoins, remainingBalance } = exit.value;
		turn.remainingCoins =
			remainingBalance !== null
				? remainingBalance
				: Math.max(0, turn.remainingCoins - chargedCoins);
	}

	protected override async onChatResponse(result: ChatResponseResult): Promise<void> {
		const turn = this.activeTurns.get(result.requestId) ?? null;
		this.activeTurns.delete(result.requestId);
		if (!turn) {
			return;
		}
		turn.cleanupAbortListener();
		await turn.closeMcpClients();

		const { uid, chatId } = this.identity;
		if (result.status !== "completed" || turn.billingError !== null) {
			await this.runtime.runPromiseExit(
				FileStorage.use((files) => files.deleteFiles(turn.generatedFiles)),
			);
			return;
		}

		const preview =
			getMessageText(result.message).slice(0, 200) ||
			(turn.generatedFiles.length > 0 ? "[file]" : "");

		await this.runtime.runPromiseExit(
			Effect.gen(function* () {
				const chats = yield* ChatRepository;
				const files = yield* FileStorage;
				const at = DateTime.toEpochMillis(yield* DateTime.now);
				yield* chats
					.saveChatTurn({
						userId: uid,
						chatId,
						title: turn.title,
						modelId: turn.modelId,
						preview,
						at,
						fileIds: [
							...new Set([...turn.attachedFileIds, ...turn.generatedFiles.map((file) => file.id)]),
						],
					})
					.pipe(
						Effect.onError((cause) =>
							Effect.logError("chat_turn_save_failed").pipe(
								Effect.annotateLogs({ uid, chatId, error: Cause.pretty(cause) }),
								Effect.andThen(files.deleteFiles(turn.generatedFiles)),
							),
						),
					);
			}),
		);
	}
}
