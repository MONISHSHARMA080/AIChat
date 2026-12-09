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
import { deleteUnattachedFiles, saveChatTurn } from "../repositories/chatRepository.ts";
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
const MAX_ATTACHED_FILES_PER_TURN = 20;
const QUEUE_RETRY_OPTIONS = { maxAttempts: 8, baseDelayMs: 1000, maxDelayMs: 30_000 };

const chatRequestBodySchema = z.object({
	model: z.string().trim().min(1),
	reasoning: z
		.enum(["provider-default", "none", "minimal", "low", "medium", "high", "xhigh", "max"])
		.nullish()
		.transform((value) => value ?? undefined),
});

const fileRowSchema = z.object({
	id: z.string(),
	chatId: z.string().nullable(),
	userId: z.string(),
	name: z.string(),
	mimeType: z.string(),
	size: z.number(),
	r2Key: z.string(),
	createdAt: z.number(),
});

const stringArraySchema = z.array(z.string());
const fileRowArraySchema = z.array(fileRowSchema);

interface ChatAgentState {
	chatId: string;
}

interface BillingPayload {
	gatewayCostUsd: number;
	idempotencyKey: string;
}

interface PersistTurnPayload {
	userId: string;
	chatId: string;
	title: string;
	modelId: string;
	preview: string;
	at: number;
	attachedFileIds: string[];
	generatedFiles: FileRow[];
}

interface ActiveTurn {
	requestId: string;
	modelId: string;
	title: string;
	attachedFileIds: string[];
	generatedFiles: FileRow[];
	costUsd: number;
}

interface ActiveTurnRow {
	request_id: string;
	model_id: string;
	title: string;
	attached_file_ids: string;
	generated_files: string;
	cost_usd: number;
}

function getMessageText(message: UIMessage): string {
	return message.parts
		.filter(isTextUIPart)
		.map((part) => part.text)
		.join("");
}

export class ChatAgent extends AIChatAgent<Env, ChatAgentState> {
	override initialState: ChatAgentState = { chatId: "" };

	private get identity(): { uid: string; chatId: string } {
		const separatorIndex = this.name.lastIndexOf(":");
		if (separatorIndex <= 0 || separatorIndex === this.name.length - 1) {
			throw new Error("invalid agent name");
		}
		return {
			uid: this.name.slice(0, separatorIndex),
			chatId: this.name.slice(separatorIndex + 1),
		};
	}

	override async onStart(): Promise<void> {
		this.ctx.storage.sql.exec(
			`CREATE TABLE IF NOT EXISTS active_turns (
				request_id TEXT PRIMARY KEY,
				model_id TEXT NOT NULL,
				title TEXT NOT NULL,
				attached_file_ids TEXT NOT NULL,
				generated_files TEXT NOT NULL,
				cost_usd REAL NOT NULL DEFAULT 0
			)`,
		);
		const { chatId } = this.identity;
		if (this.state.chatId !== chatId) {
			this.setState({ chatId });
		}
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

	async persistChatTurn(payload: PersistTurnPayload): Promise<void> {
		await saveChatTurn(this.env.DB, payload);
	}

	private saveActiveTurn(turn: ActiveTurn): void {
		this.ctx.storage.sql.exec(
			`INSERT OR REPLACE INTO active_turns (
				request_id, model_id, title, attached_file_ids, generated_files, cost_usd
			) VALUES (?, ?, ?, ?, ?, ?)`,
			turn.requestId,
			turn.modelId,
			turn.title,
			JSON.stringify(turn.attachedFileIds),
			JSON.stringify(turn.generatedFiles),
			turn.costUsd,
		);
	}

	private consumeActiveTurn(requestId: string): ActiveTurn | null {
		const rows = this.sql<ActiveTurnRow>`
			SELECT request_id, model_id, title, attached_file_ids, generated_files, cost_usd
			FROM active_turns
			WHERE request_id = ${requestId}
			LIMIT 1
		`;
		this.ctx.storage.sql.exec("DELETE FROM active_turns WHERE request_id = ?", requestId);
		const row = rows[0];
		if (!row) {
			return null;
		}
		const attached = stringArraySchema.safeParse(JSON.parse(row.attached_file_ids));
		const generated = fileRowArraySchema.safeParse(JSON.parse(row.generated_files));
		return {
			requestId: row.request_id,
			modelId: row.model_id,
			title: row.title,
			attachedFileIds: attached.success ? attached.data : [],
			generatedFiles: generated.success ? generated.data : [],
			costUsd: row.cost_usd,
		};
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
		const [coinBalance, hydratedMessages] = await Promise.all([
			getUserCoinBalance(billingConfig, uid),
			hydrateModelMessages(this.messages, this.env.FILES_BUCKET, uid),
		]);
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
		].slice(0, MAX_ATTACHED_FILES_PER_TURN);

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
			hydratedMessages,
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
		hydratedMessages: UIMessage[];
		gatewayApiKey: string;
		availableBudgetUsd: number;
		reasoning: z.infer<typeof chatRequestBodySchema>["reasoning"];
		abortSignal?: AbortSignal;
	}): Promise<Response> {
		this.saveActiveTurn(params.turn);
		const tools = createChatTools({
			db: this.env.DB,
			filesBucket: this.env.FILES_BUCKET,
			uid: params.uid,
			chatId: params.chatId,
			attachedFileIds: params.turn.attachedFileIds,
			generatedFiles: params.turn.generatedFiles,
			onGeneratedFile: () => {
				this.ctx.storage.sql.exec(
					"UPDATE active_turns SET generated_files = ? WHERE request_id = ?",
					JSON.stringify(params.turn.generatedFiles),
					params.turn.requestId,
				);
			},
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
				this.ctx.storage.sql.exec(
					"UPDATE active_turns SET cost_usd = ? WHERE request_id = ?",
					params.turn.costUsd,
					params.turn.requestId,
				);
			},
		});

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
					return "An error occurred.";
				},
			}),
		});
	}

	protected override async onChatResponse(result: ChatResponseResult): Promise<void> {
		const turn = this.consumeActiveTurn(result.requestId);
		if (!turn) {
			return;
		}

		const { uid, chatId } = this.identity;
		if (turn.costUsd > 0) {
			try {
				await this.queue(
					"deductTurnCoins",
					{ gatewayCostUsd: turn.costUsd, idempotencyKey: result.requestId },
					{ id: result.requestId, retry: QUEUE_RETRY_OPTIONS },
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
			await Promise.all([
				deleteFilesFromR2(this.env.FILES_BUCKET, turn.generatedFiles),
				deleteUnattachedFiles(
					this.env.DB,
					uid,
					turn.generatedFiles.map((file) => file.id),
				),
			]);
			return;
		}

		const preview =
			getMessageText(result.message).slice(0, 200) ||
			(turn.generatedFiles.length > 0 ? "[file]" : "");

		try {
			await this.queue(
				"persistChatTurn",
				{
					userId: uid,
					chatId,
					title: turn.title,
					modelId: turn.modelId,
					preview,
					at: Date.now(),
					attachedFileIds: turn.attachedFileIds,
					generatedFiles: turn.generatedFiles,
				},
				{ id: `persist:${result.requestId}`, retry: QUEUE_RETRY_OPTIONS },
			);
		} catch (error) {
			logEvent("error", "chat_turn_queue_failed", {
				uid,
				chatId,
				error: error instanceof Error ? error.message : String(error),
			});
		}
	}
}
