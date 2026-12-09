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
import {
	deleteUnattachedFiles,
	getChatFilesMetadata,
	saveChatTurn,
} from "../repositories/chatRepository.ts";
import {
	deductCoinsOrThrow,
	extractStepCostUsd,
	getUserUsage,
} from "../services/billingService.ts";
import {
	deleteR2Keys,
	extractFileIdFromUrl,
	fileR2Key,
	hydrateModelMessages,
} from "../services/chatMediaService.ts";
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

const stringArraySchema = z.array(z.string());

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
	fileIdsToAttach: string[];
}

interface ActiveTurn {
	requestId: string;
	modelId: string;
	title: string;
	attachedFileIds: string[];
	generatedFileIds: string[];
	costUsd: number;
}

interface ActiveTurnRow {
	request_id: string;
	model_id: string;
	title: string;
	attached_file_ids: string;
	generated_file_ids: string;
	cost_usd: number;
}

function getMessageText(message: UIMessage): string {
	return message.parts
		.filter(isTextUIPart)
		.map((part) => part.text)
		.join("");
}

function parseStringArrayJson(raw: string): string[] {
	try {
		const parsed = stringArraySchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : [];
	} catch {
		return [];
	}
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
			`CREATE TABLE IF NOT EXISTS active_turns_v2 (
				request_id TEXT PRIMARY KEY,
				model_id TEXT NOT NULL,
				title TEXT NOT NULL,
				attached_file_ids TEXT NOT NULL,
				generated_file_ids TEXT NOT NULL,
				cost_usd REAL NOT NULL DEFAULT 0
			)`,
		);
		const { uid, chatId } = this.identity;
		if (this.state.chatId !== chatId) {
			this.setState({ chatId });
		}
		await this.reconcileStaleTurns(uid);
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

	private async reconcileStaleTurns(uid: string): Promise<void> {
		const staleRows = this.sql<ActiveTurnRow>`
			SELECT request_id, model_id, title, attached_file_ids, generated_file_ids, cost_usd
			FROM active_turns_v2
		`;
		for (const row of staleRows) {
			const generatedFileIds = parseStringArrayJson(row.generated_file_ids);
			if (row.cost_usd > 0) {
				await this.queue(
					"deductTurnCoins",
					{ gatewayCostUsd: row.cost_usd, idempotencyKey: row.request_id },
					{ id: row.request_id, retry: QUEUE_RETRY_OPTIONS },
				);
			}
			await this.cleanupGeneratedFiles(uid, generatedFileIds);
			this.ctx.storage.sql.exec("DELETE FROM active_turns_v2 WHERE request_id = ?", row.request_id);
		}
	}

	private async cleanupGeneratedFiles(uid: string, fileIds: readonly string[]): Promise<void> {
		if (fileIds.length === 0) {
			return;
		}
		await Promise.all([
			deleteR2Keys(
				this.env.FILES_BUCKET,
				fileIds.map((fileId) => fileR2Key(uid, fileId)),
			),
			deleteUnattachedFiles(this.env.DB, uid, fileIds),
		]);
	}

	private readActiveTurn(requestId: string): ActiveTurn | null {
		const rows = this.sql<ActiveTurnRow>`
			SELECT request_id, model_id, title, attached_file_ids, generated_file_ids, cost_usd
			FROM active_turns_v2
			WHERE request_id = ${requestId}
			LIMIT 1
		`;
		const row = rows[0];
		if (!row) {
			return null;
		}
		return {
			requestId: row.request_id,
			modelId: row.model_id,
			title: row.title,
			attachedFileIds: parseStringArrayJson(row.attached_file_ids),
			generatedFileIds: parseStringArrayJson(row.generated_file_ids),
			costUsd: row.cost_usd,
		};
	}

	override async onChatMessage(
		_onFinish: GenerateTextOnEndCallback,
		options?: OnChatMessageOptions,
	): Promise<Response> {
		const parsedBody = chatRequestBodySchema.safeParse(options?.body ?? {});
		if (!parsedBody.success) {
			throw new Error("invalid request body");
		}
		if (!options?.requestId) {
			throw new Error("requestId is required");
		}
		const { model, reasoning } = parsedBody.data;
		const { uid, chatId } = this.identity;

		const billingConfig = getBillingConfig(this.env);
		const gatewayApiKey = requireEnv(this.env.AI_GATEWAY_API_KEY, "AI_GATEWAY_API_KEY");
		const coinBalance = (await getUserUsage(billingConfig, uid)).balance;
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

		const chatFiles = await getChatFilesMetadata(this.env.DB, uid, chatId, attachedFileIds);
		const allowedFileIds = new Set(chatFiles.map((file) => file.id));
		const hydratedMessages = await hydrateModelMessages(
			this.messages,
			this.env.FILES_BUCKET,
			uid,
			allowedFileIds,
		);

		const userText = latestUserMessage ? getMessageText(latestUserMessage) : "";
		const firstLine = userText
			.split("\n")
			.map((line) => line.trim())
			.find((line) => line.length > 0);
		const turn: ActiveTurn = {
			requestId: options.requestId,
			modelId: model,
			title: (firstLine || "New chat").slice(0, 48),
			attachedFileIds,
			generatedFileIds: [],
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
			abortSignal: options.abortSignal,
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
		const tools = createChatTools({
			db: this.env.DB,
			filesBucket: this.env.FILES_BUCKET,
			uid: params.uid,
			chatId: params.chatId,
			attachedFileIds: params.turn.attachedFileIds,
			generatedFileIds: params.turn.generatedFileIds,
			abortSignal: params.abortSignal,
			onGeneratedFile: () => {
				this.ctx.storage.sql.exec(
					"UPDATE active_turns_v2 SET generated_file_ids = ? WHERE request_id = ?",
					JSON.stringify(params.turn.generatedFileIds),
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
					"UPDATE active_turns_v2 SET cost_usd = ? WHERE request_id = ?",
					params.turn.costUsd,
					params.turn.requestId,
				);
			},
		});

		this.ctx.storage.sql.exec(
			`INSERT OR REPLACE INTO active_turns_v2 (
				request_id, model_id, title, attached_file_ids, generated_file_ids, cost_usd
			) VALUES (?, ?, ?, ?, ?, ?)`,
			params.turn.requestId,
			params.turn.modelId,
			params.turn.title,
			JSON.stringify(params.turn.attachedFileIds),
			JSON.stringify(params.turn.generatedFileIds),
			params.turn.costUsd,
		);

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
		const turn = this.readActiveTurn(result.requestId);
		if (!turn) {
			return;
		}

		const { uid, chatId } = this.identity;
		if (result.status !== "completed") {
			if (turn.costUsd > 0) {
				await this.queue(
					"deductTurnCoins",
					{ gatewayCostUsd: turn.costUsd, idempotencyKey: result.requestId },
					{ id: result.requestId, retry: QUEUE_RETRY_OPTIONS },
				);
			}
			await this.cleanupGeneratedFiles(uid, turn.generatedFileIds);
			this.ctx.storage.sql.exec(
				"DELETE FROM active_turns_v2 WHERE request_id = ?",
				result.requestId,
			);
			return;
		}

		const preview =
			getMessageText(result.message).slice(0, 200) ||
			(turn.generatedFileIds.length > 0 ? "[file]" : "");
		const persistPayload: PersistTurnPayload = {
			userId: uid,
			chatId,
			title: turn.title,
			modelId: turn.modelId,
			preview,
			at: Date.now(),
			fileIdsToAttach: [...new Set([...turn.attachedFileIds, ...turn.generatedFileIds])],
		};

		try {
			await saveChatTurn(this.env.DB, persistPayload);
		} catch (error) {
			logEvent("warn", "chat_turn_inline_save_failed", {
				uid,
				chatId,
				error: error instanceof Error ? error.message : String(error),
			});
			await this.queue("persistChatTurn", persistPayload, {
				id: `persist:${result.requestId}`,
				retry: QUEUE_RETRY_OPTIONS,
			});
		}

		if (turn.costUsd > 0) {
			await this.queue(
				"deductTurnCoins",
				{ gatewayCostUsd: turn.costUsd, idempotencyKey: result.requestId },
				{ id: result.requestId, retry: QUEUE_RETRY_OPTIONS },
			);
		}

		this.ctx.storage.sql.exec("DELETE FROM active_turns_v2 WHERE request_id = ?", result.requestId);
	}
}
