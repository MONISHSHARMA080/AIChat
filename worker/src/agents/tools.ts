import { tool } from "ai";
import { z } from "zod";
import { getChatFileById, getChatFilesMetadata } from "../repositories/chatRepository.ts";
import {
	fileUrlForId,
	isReadableTextMediaType,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
	storeFile,
} from "../services/chatMediaService.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;
const TEXT_ENCODER = new TextEncoder();

interface ChatToolContext {
	db: D1Database;
	filesBucket: R2Bucket;
	uid: string;
	chatId: string;
	attachedFileIds: readonly string[];
	generatedFileIds: string[];
	onGeneratedFile: (fileId: string) => void;
	abortSignal?: AbortSignal;
}

function createListChatFilesTool(context: ChatToolContext) {
	return tool({
		description: "List files uploaded or generated in this chat session.",
		inputSchema: z.object({}),
		execute: async () => {
			const pendingIds = [...new Set([...context.attachedFileIds, ...context.generatedFileIds])];
			const savedFiles = await getChatFilesMetadata(
				context.db,
				context.uid,
				context.chatId,
				pendingIds,
			);
			return {
				files: savedFiles.map((file) => ({
					id: file.id,
					name: file.name,
					mimeType: file.mimeType,
					size: file.size,
					url: fileUrlForId(file.id),
					createdAt: file.createdAt,
				})),
			};
		},
	});
}

function createReadChatFileTool(context: ChatToolContext) {
	return tool({
		description: "Read the text contents of a text-based file stored in this chat session.",
		inputSchema: z.object({
			fileId: z.string().min(1),
		}),
		execute: async ({ fileId }) => {
			const pendingIds = [...new Set([...context.attachedFileIds, ...context.generatedFileIds])];
			const file = await getChatFileById(
				context.db,
				context.uid,
				context.chatId,
				fileId,
				pendingIds,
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
			const object = await context.filesBucket.get(file.r2Key, {
				range: { offset: 0, length: MAX_READABLE_TEXT_CHARS * 4 },
			});
			if (!object) {
				return { found: false, error: "file missing from storage" };
			}
			const decoded = await object.text();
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
		},
	});
}

function createTextFileTool(context: ChatToolContext) {
	let reservedCount = context.generatedFileIds.length;
	return tool({
		description:
			"Create a downloadable text, markdown, JSON, CSV, or code file to include in the assistant response.",
		inputSchema: z.object({
			name: z.string().trim().min(1).max(255),
			mimeType: z.string().min(1).default("text/plain"),
			content: z.string().min(1),
		}),
		execute: async ({ name, mimeType, content }) => {
			if (context.abortSignal?.aborted) {
				return { created: false, error: "turn cancelled" };
			}
			if (reservedCount >= MAX_GENERATED_FILES_PER_TURN) {
				return { created: false, error: "maximum generated file limit reached" };
			}
			if (!isReadableTextMediaType(mimeType)) {
				return { created: false, error: "mimeType must be a text media type" };
			}
			const encoded = TEXT_ENCODER.encode(content);
			if (encoded.byteLength > MAX_FILE_BYTES) {
				return { created: false, error: "file exceeds maximum byte size" };
			}

			reservedCount += 1;
			try {
				const generatedFile = await storeFile({
					db: context.db,
					filesBucket: context.filesBucket,
					uid: context.uid,
					name,
					mimeType,
					body: encoded,
					size: encoded.byteLength,
				});
				context.generatedFileIds.push(generatedFile.id);
				context.onGeneratedFile(generatedFile.id);
				return {
					created: true,
					id: generatedFile.id,
					name: generatedFile.name,
					mimeType: generatedFile.mimeType,
					size: generatedFile.size,
					url: fileUrlForId(generatedFile.id),
				};
			} catch (error) {
				reservedCount -= 1;
				throw error;
			}
		},
	});
}

export function createChatTools(context: ChatToolContext) {
	return {
		listChatFiles: createListChatFilesTool(context),
		readChatFile: createReadChatFileTool(context),
		createTextFile: createTextFileTool(context),
	};
}
