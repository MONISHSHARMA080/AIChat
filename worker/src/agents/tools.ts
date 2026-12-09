import { tool } from "ai";
import { z } from "zod";
import {
	getChatFileById,
	getChatFilesMetadata,
	insertFile,
} from "../repositories/chatRepository.ts";
import {
	deleteFilesFromR2,
	fileUrlForId,
	isReadableTextMediaType,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
	storeFileInR2,
} from "../services/chatMediaService.ts";
import type { FileRow } from "../types/chat.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;

interface ChatToolContext {
	db: D1Database;
	filesBucket: R2Bucket;
	uid: string;
	chatId: string;
	attachedFileIds: readonly string[];
	generatedFiles: FileRow[];
	onGeneratedFile: (file: FileRow) => void;
}

function createListChatFilesTool(context: ChatToolContext) {
	return tool({
		description: "List files uploaded or generated in this chat session.",
		inputSchema: z.object({}),
		execute: async () => {
			const savedFiles = await getChatFilesMetadata(
				context.db,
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
			const file =
				context.generatedFiles.find((entry) => entry.id === fileId) ??
				(await getChatFileById(
					context.db,
					context.uid,
					context.chatId,
					fileId,
					context.attachedFileIds,
				));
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
	return tool({
		description:
			"Create a downloadable text, markdown, JSON, CSV, or code file to include in the assistant response.",
		inputSchema: z.object({
			name: z.string().trim().min(1).max(255),
			mimeType: z.string().min(1).default("text/plain"),
			content: z.string().min(1),
		}),
		execute: async ({ name, mimeType, content }) => {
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

			const generatedFile = await storeFileInR2({
				filesBucket: context.filesBucket,
				uid: context.uid,
				chatId: null,
				name,
				mimeType,
				fallbackMimeType: "text/plain",
				body: encoded,
				size: encoded.byteLength,
			});
			try {
				await insertFile(context.db, generatedFile);
			} catch (error) {
				await deleteFilesFromR2(context.filesBucket, [generatedFile]);
				throw error;
			}
			context.generatedFiles.push(generatedFile);
			context.onGeneratedFile(generatedFile);
			return {
				created: true,
				id: generatedFile.id,
				name: generatedFile.name,
				mimeType: generatedFile.mimeType,
				size: generatedFile.size,
				url: fileUrlForId(generatedFile.id),
			};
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
