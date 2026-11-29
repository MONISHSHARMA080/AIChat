import { getAgentByName } from "agents";
import { z } from "zod";
import { AppError, parseJsonBody, resolveOrThrowUnavailable } from "./http.ts";
import { authenticateRequest } from "./middleware/firebaseAuth.ts";
import { getChatById, listChats } from "./repositories/chatRepository.ts";
import { getRevenueCatConfig, getUserUsage } from "./services/billingService.ts";
import {
	fileUrlForId,
	isValidFileId,
	MAX_FILE_BYTES,
	r2KeyFor,
	storeFileInR2,
} from "./services/chatMediaService.ts";
import { fetchAvailableModels } from "./services/modelCatalogService.ts";

export { ChatAgent } from "./agents/chatAgent.ts";

const listChatsSchema = z.object({
	limit: z.number().int().min(1).max(50).default(20),
	cursor: z
		.object({
			updatedAt: z.number().int().nonnegative(),
			id: z.string().trim().min(1),
		})
		.nullish()
		.default(null),
});

const chatIdSchema = z.object({
	chatId: z.string().trim().min(1),
});

const fileIdSchema = z.object({
	fileId: z.string().trim().min(1).refine(isValidFileId, "invalid file id"),
});

function assertMethod(request: Request, method: string): void {
	if (request.method !== method) {
		throw new AppError("method-not-allowed", "method not allowed");
	}
}

async function assertOwnedChat(db: D1Database, uid: string, chatId: string): Promise<void> {
	if (!chatId || chatId.includes(":")) {
		throw new AppError("invalid-argument", "invalid chat id");
	}
	if (!(await getChatById(db, uid, chatId))) {
		throw new AppError("not-found", "chat not found");
	}
}

async function handleChatAgent(request: Request, env: Env, uid: string): Promise<Response> {
	if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
		throw new AppError("invalid-argument", "websocket upgrade required");
	}

	const rawChatId = request.headers.get("X-Chat-Id");
	let chatId: string;
	if (rawChatId === null) {
		chatId = crypto.randomUUID();
	} else {
		chatId = rawChatId.trim();
		await assertOwnedChat(env.DB, uid, chatId);
	}

	const agent = await getAgentByName(env.CHAT_AGENT, `${uid}:${chatId}`);
	return agent.fetch(request);
}

async function handleUploadFile(request: Request, env: Env, uid: string): Promise<Response> {
	const contentLength = Number(request.headers.get("Content-Length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES + 64 * 1024) {
		throw new AppError("invalid-argument", "file exceeds maximum byte size");
	}

	let formData: FormData;
	try {
		formData = await request.formData();
	} catch {
		throw new AppError("invalid-argument", "expected multipart form data");
	}

	const entry = formData.get("file");
	if (!(entry instanceof File)) {
		throw new AppError("invalid-argument", "missing file field");
	}
	if (entry.size === 0) {
		throw new AppError("invalid-argument", "empty file");
	}
	if (entry.size > MAX_FILE_BYTES) {
		throw new AppError("invalid-argument", "file exceeds maximum byte size");
	}

	const stored = await storeFileInR2({
		filesBucket: env.FILES_BUCKET,
		uid,
		name: (entry.name || "file").slice(0, 255),
		mimeType: entry.type || "application/octet-stream",
		bytes: new Uint8Array(await entry.arrayBuffer()),
	});

	return Response.json(
		{
			id: stored.id,
			name: stored.name,
			mimeType: stored.mimeType,
			size: stored.size,
			url: fileUrlForId(stored.id),
			createdAt: stored.createdAt,
		},
		{ status: 201 },
	);
}

async function handleDownloadFile(request: Request, env: Env, uid: string): Promise<Response> {
	const { fileId } = await parseJsonBody(request, fileIdSchema);
	const object = await env.FILES_BUCKET.get(r2KeyFor(uid, fileId));
	if (!object) {
		throw new AppError("not-found", "file not found");
	}

	const name = object.customMetadata?.name ?? fileId;
	const headers = new Headers({
		"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(name.toWellFormed())}`,
		"Cache-Control": "private, no-store",
		"X-Content-Type-Options": "nosniff",
		"Content-Length": String(object.size),
		ETag: object.httpEtag,
	});
	object.writeHttpMetadata(headers);
	if (!headers.has("Content-Type")) {
		headers.set("Content-Type", "application/octet-stream");
	}

	return new Response(object.body, { status: 200, headers });
}

export default {
	async fetch(request: Request, env: Env): Promise<Response> {
		try {
			const rawPath = new URL(request.url).pathname;
			const pathname = rawPath.length > 1 && rawPath.endsWith("/") ? rawPath.slice(0, -1) : rawPath;

			if (pathname === "/health") {
				assertMethod(request, "GET");
				return Response.json({ status: "ok" });
			}

			const uid = await authenticateRequest(request, env);

			switch (pathname) {
				case "/usage":
					assertMethod(request, "GET");
					return Response.json(
						await resolveOrThrowUnavailable(
							getUserUsage(getRevenueCatConfig(env), uid),
							"balance is temporarily unavailable",
						),
					);
				case "/models":
					assertMethod(request, "GET");
					return Response.json({
						models: await resolveOrThrowUnavailable(
							fetchAvailableModels(env),
							"could not load models",
						),
					});
				case "/agents/chat-agent":
					return await handleChatAgent(request, env, uid);
				case "/chats": {
					assertMethod(request, "POST");
					const { limit, cursor } = await parseJsonBody(request, listChatsSchema, {
						allowEmpty: true,
					});
					return Response.json(await listChats(env.DB, uid, limit, cursor));
				}
				case "/chats/messages": {
					assertMethod(request, "POST");
					const { chatId } = await parseJsonBody(request, chatIdSchema);
					await assertOwnedChat(env.DB, uid, chatId);
					const agent = await getAgentByName(env.CHAT_AGENT, `${uid}:${chatId}`);
					const response = await agent.fetch(new Request("https://chat-agent/get-messages"));
					const headers = new Headers(response.headers);
					headers.set("Cache-Control", "private, no-store");
					return new Response(response.body, { status: response.status, headers });
				}
				case "/files":
					assertMethod(request, "POST");
					return await handleUploadFile(request, env, uid);
				case "/files/download":
					assertMethod(request, "POST");
					return await handleDownloadFile(request, env, uid);
				default:
					return Response.json(
						{ error: { code: "not-found", message: "not found" } },
						{ status: 404 },
					);
			}
		} catch (error) {
			if (error instanceof AppError) {
				return Response.json(
					{ error: { code: error.code, message: error.message } },
					{ status: error.status },
				);
			}
			console.error(
				JSON.stringify({
					event: "unhandled_worker_error",
					error: error instanceof Error ? error.message : String(error),
				}),
			);
			return Response.json(
				{ error: { code: "internal", message: "internal server error" } },
				{ status: 500 },
			);
		}
	},
} satisfies ExportedHandler<Env>;
