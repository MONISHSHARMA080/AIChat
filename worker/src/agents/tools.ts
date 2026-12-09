import { tool } from "ai";
import { Effect } from "effect";
import { z } from "zod";
import { InternalError } from "../errors.ts";
import { logEvent } from "../logger.ts";
import { getChatFileById, getChatFilesMetadata } from "../repositories/chatRepository.ts";
import { runAgentEffect } from "../runtime.ts";
import {
	fileUrlForId,
	getFileObject,
	isReadableTextMediaType,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
	storeFile,
} from "../services/chatMediaService.ts";
import type { FileRow } from "../types/chat.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;

interface ChatToolContext {
	env: Env;
	uid: string;
	chatId: string;
	attachedFileIds: readonly string[];
	generatedFiles: FileRow[];
}

function createListChatFilesTool(context: ChatToolContext) {
	return tool({
		description: "List files uploaded or generated in this chat session.",
		inputSchema: z.object({}),
		execute: () =>
			runAgentEffect(
				Effect.gen(function* () {
					const savedFiles = yield* getChatFilesMetadata(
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
				context.env,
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
			runAgentEffect(
				Effect.gen(function* () {
					const file =
						context.generatedFiles.find((entry) => entry.id === fileId) ??
						(yield* getChatFileById(context.uid, context.chatId, fileId));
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
					const object = yield* getFileObject(file.r2Key, {
						range: { offset: 0, length: MAX_READABLE_TEXT_CHARS * 4 },
					});
					if (!object) {
						return { found: false, error: "file missing from storage" };
					}
					const decoded = yield* Effect.tryPromise({
						try: () => object.text(),
						catch: (error) => {
							logEvent("error", "r2_text_read_failed", {
								fileId,
								error: error instanceof Error ? error.message : String(error),
							});
							return new InternalError({ message: "failed to read file" });
						},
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
				context.env,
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
			runAgentEffect(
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

					const generatedFile = yield* storeFile({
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
				context.env,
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
