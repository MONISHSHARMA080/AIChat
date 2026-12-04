import { tool } from "ai";
import { Effect, Option } from "effect";
import { z } from "zod";
import { ChatRepository } from "../repositories/chatRepository.ts";
import type { AgentRuntime } from "../runtime.ts";
import {
	ChatMediaService,
	fileUrlForId,
	isReadableTextMediaType,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
} from "../services/chatMediaService.ts";
import type { FileRow } from "../types/chat.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;

interface ChatToolContext {
	readonly runtime: AgentRuntime;
	readonly uid: string;
	readonly chatId: string;
	readonly attachedFileIds: readonly string[];
	readonly generatedFiles: FileRow[];
}

function createListChatFilesTool(context: ChatToolContext) {
	return tool({
		description: "List files uploaded or generated in this chat session.",
		inputSchema: z.object({}),
		execute: () =>
			context.runtime.runPromise(
				Effect.gen(function* () {
					const chats = yield* ChatRepository;
					const savedFiles = yield* chats.getChatFilesMetadata(
						context.uid,
						context.chatId,
						context.attachedFileIds,
					);
					const filesById = new Map(
						[...savedFiles, ...context.generatedFiles].map((file) => [
							file.id,
							{
								id: file.id,
								name: file.name,
								mimeType: file.mimeType,
								size: file.size,
								url: fileUrlForId(file.id),
								createdAt: file.createdAt,
							},
						]),
					);
					return { files: [...filesById.values()] };
				}),
			),
	});
}

function createReadChatFileTool(context: ChatToolContext) {
	return tool({
		description: "Read the text contents of a text-based file stored in this chat session.",
		inputSchema: z.object({
			fileId: z.string().min(1),
		}),
		execute: ({ fileId }) =>
			context.runtime.runPromise(
				Effect.gen(function* () {
					const chats = yield* ChatRepository;
					const media = yield* ChatMediaService;
					const localFile = context.generatedFiles.find((entry) => entry.id === fileId);
					const file =
						localFile ??
						Option.getOrUndefined(
							yield* chats.getChatFileById(context.uid, context.chatId, fileId),
						);
					if (!file) {
						return { found: false, error: "file not found" };
					}
					if (!isReadableTextMediaType(file.mimeType)) {
						return {
							found: true,
							id: file.id,
							name: file.name,
							mimeType: file.mimeType,
							size: file.size,
							error: "binary file cannot be decoded as UTF-8 text",
						};
					}
					const maybeObject = yield* media.getFileObject(file.r2Key, {
						range: { offset: 0, length: MAX_READABLE_TEXT_CHARS * 4 },
					});
					if (Option.isNone(maybeObject)) {
						return { found: false, error: "file missing from storage" };
					}
					const object = maybeObject.value;
					const decoded = yield* Effect.tryPromise({
						try: () => object.text(),
						catch: (cause) => cause,
					});
					const truncated =
						decoded.length > MAX_READABLE_TEXT_CHARS || file.size > MAX_READABLE_TEXT_CHARS * 4;
					return {
						found: true,
						id: file.id,
						name: file.name,
						mimeType: file.mimeType,
						size: file.size,
						truncated,
						content:
							decoded.length > MAX_READABLE_TEXT_CHARS
								? decoded.slice(0, MAX_READABLE_TEXT_CHARS).toWellFormed()
								: decoded,
					};
				}),
			),
	});
}

function createTextFileTool(context: ChatToolContext) {
	return tool({
		description:
			"Create a downloadable text, markdown, JSON, CSV, or code file to include in the assistant response.",
		inputSchema: z.object({
			name: z.string().trim().min(1).max(255),
			mimeType: z.string().min(1).default("text/plain"),
			content: z.string().min(1),
		}),
		execute: ({ name, mimeType, content }) =>
			context.runtime.runPromise(
				Effect.gen(function* () {
					if (context.generatedFiles.length >= MAX_GENERATED_FILES_PER_TURN) {
						return { created: false, error: "maximum generated file limit reached" };
					}
					if (!isReadableTextMediaType(mimeType)) {
						return { created: false, error: "mimeType must be a text media type" };
					}
					const encoded = new TextEncoder().encode(content);
					if (encoded.byteLength > MAX_FILE_BYTES) {
						return { created: false, error: "file exceeds maximum byte size" };
					}

					const media = yield* ChatMediaService;
					const generatedFile = yield* media.storeFile({
						uid: context.uid,
						chatId: context.chatId,
						name,
						mimeType,
						fallbackMimeType: "text/plain",
						bytes: encoded,
					});
					context.generatedFiles.push(generatedFile);
					return {
						created: true,
						id: generatedFile.id,
						name: generatedFile.name,
						mimeType: generatedFile.mimeType,
						size: generatedFile.size,
						url: fileUrlForId(generatedFile.id),
					};
				}),
			),
	});
}

export function createChatTools(context: ChatToolContext) {
	return {
		listChatFiles: createListChatFilesTool(context),
		readChatFile: createReadChatFileTool(context),
		createTextFile: createTextFileTool(context),
	};
}
