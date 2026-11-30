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
import { z } from "zod";
import { getBillingConfig, requireEnv } from "../env.ts";
import { logEvent } from "../logger.ts";
import { saveChatTurn } from "../repositories/chatRepository.ts";
import {
	deductCoinsOrThrow,
	extractStepCostUsd,
	getUserCoinBalance,
} from "../services/billingService.ts";
import {
	deleteFilesFromR2,
	extractFileIdFromUrl,
	hydrateModelMessages,
} from "../services/chatMediaService.ts";
import type { FileRow } from "../types/chat.ts";
import { createChatTools } from "./tools.ts";

const AGENT_INSTRUCTIONS =
	"You are a concise, helpful AI assistant. You have tools to inspect chat files and create downloadable text files. Use tools only when they genuinely help answer the user's request.";

const chatRequestBodySchema = z.object({
	model: z.string().trim().min(1),
	reasoning: z
		.enum(["provider-default", "none", "minimal", "low", "medium", "high", "xhigh", "max"])
		.nullish()
		.transform((value) => value ?? undefined),
});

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

function deriveChatTitle(text: string): string {
	const firstLine = text
		.split("\n")
		.map((line) => line.trim())
		.find((line) => line.length > 0);
	return (firstLine || "New chat").slice(0, 48);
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

	async deductTurnCoins(payload: BillingPayload): Promise<void> {
		await deductCoinsOrThrow(
			getBillingConfig(this.env),
			this.identity.uid,
			payload.gatewayCostUsd,
			payload.idempotencyKey,
		);
	}

	override async onChatMessage(
		_onFinish: GenerateTextOnEndCallback,
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const parsedBody = chatRequestBodySchema.safeParse(options?.body ?? {});
		if (!parsedBody.success) {
			throw new Error("model is required");
		}
		const { model, reasoning } = parsedBody.data;
		const { uid, chatId } = this.identity;

		const billingConfig = getBillingConfig(this.env);
		const gatewayApiKey = requireEnv(this.env.AI_GATEWAY_API_KEY, "AI_GATEWAY_API_KEY");
		const coinBalance = await getUserCoinBalance(billingConfig, uid);
		if (coinBalance <= 0) {
			throw new Error("insufficient credits");
		}

		const latestUserMessage = this.messages.findLast((message) => message.role === "user");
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
			modelId: model,
			title: (firstLine || "New chat").slice(0, 48),
			attachedFileIds,
			generatedFiles: [],
			costUsd: 0,
		};

		return this.streamTurnResponse({
			uid,
			chatId,
			turn,
			gatewayApiKey,
			availableBudgetUsd: coinBalance * billingConfig.usdPerCoin,
			reasoning,
			abortSignal: options?.abortSignal,
		});
	}

	private async streamTurnResponse(params: {
		uid: string;
		chatId: string;
		turn: ActiveTurn;
		gatewayApiKey: string;
		availableBudgetUsd: number;
		reasoning: z.infer<typeof chatRequestBodySchema>["reasoning"];
		abortSignal?: AbortSignal;
	}): Promise<Response> {
		const hydratedMessages = await hydrateModelMessages(
			this.messages,
			this.env.FILES_BUCKET,
			params.uid,
		);
		const tools = createChatTools({
			db: this.env.DB,
			filesBucket: this.env.FILES_BUCKET,
			uid: params.uid,
			chatId: params.chatId,
			attachedFileIds: params.turn.attachedFileIds,
			generatedFiles: params.turn.generatedFiles,
		});
		const modelMessages = pruneMessages({
			messages: await convertToModelMessages(hydratedMessages, { tools }),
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

	protected override async onChatResponse(result: ChatResponseResult): Promise<void> {
		const turn = this.activeTurn?.requestId === result.requestId ? this.activeTurn : null;
		this.activeTurn = null;
		if (!turn) {
			return;
		}

		const { uid, chatId } = this.identity;
		if (turn.costUsd > 0) {
			try {
				await this.queue(
					"deductTurnCoins",
					{ gatewayCostUsd: turn.costUsd, idempotencyKey: result.requestId },
					{ id: result.requestId, retry: { maxAttempts: 5, baseDelayMs: 500, maxDelayMs: 3000 } },
				);
			} catch (error) {
				logEvent("error", "billing_queue_failed", {
					uid,
					chatId,
					error: error instanceof Error ? error.message : String(error),
				});
			}
		}

		if (result.status !== "completed") {
			await deleteFilesFromR2(this.env.FILES_BUCKET, turn.generatedFiles);
			return;
		}

		const preview =
			getMessageText(result.message).slice(0, 200) ||
			(turn.generatedFiles.length > 0 ? "[file]" : "");

		try {
			await saveChatTurn(this.env.DB, {
				userId: uid,
				chatId,
				title: turn.title,
				modelId: turn.modelId,
				preview,
				at: Date.now(),
				attachedFileIds: turn.attachedFileIds,
				generatedFiles: turn.generatedFiles,
			});
		} catch (error) {
			logEvent("error", "chat_turn_save_failed", {
				uid,
				chatId,
				error: error instanceof Error ? error.message : String(error),
			});
			await deleteFilesFromR2(this.env.FILES_BUCKET, turn.generatedFiles);
		}
	}
}
