import { getToolName, isFileUIPart, isToolUIPart, tool, type UIMessage } from "ai";
import { z } from "zod";
import {
	extractFileIdFromUrl,
	fileUrlForId,
	isReadableTextMediaType,
	isValidFileId,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
	r2KeyFor,
	storeFileInR2,
	type StoredFile,
} from "../services/chatMediaService.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;

interface ChatFileSummary {
	id: string;
	name: string;
	mimeType: string;
	url: string;
	size?: number;
	createdAt?: number;
}

function collectChatFiles(
	messages: readonly UIMessage[],
	generatedFiles: readonly StoredFile[],
): Map<string, ChatFileSummary> {
	const filesById = new Map<string, ChatFileSummary>();

	for (const message of messages) {
		for (const part of message.parts) {
			if (isFileUIPart(part)) {
				const id = extractFileIdFromUrl(part.url);
				if (id) {
					filesById.set(id, {
						id,
						name: part.filename ?? id,
						mimeType: part.mediaType,
						url: part.url,
					});
				}
				continue;
			}
			if (
				isToolUIPart(part) &&
				getToolName(part) === "createTextFile" &&
				part.state === "output-available" &&
				typeof part.output === "object" &&
				part.output !== null &&
				"created" in part.output &&
				part.output.created === true
			) {
				const output = part.output as Partial<ChatFileSummary>;
				if (typeof output.id === "string" && isValidFileId(output.id)) {
					filesById.set(output.id, {
						id: output.id,
						name: output.name ?? output.id,
						mimeType: output.mimeType ?? "text/plain",
						size: output.size,
						url: output.url ?? fileUrlForId(output.id),
						createdAt: output.createdAt,
					});
				}
			}
		}
	}

	for (const file of generatedFiles) {
		filesById.set(file.id, {
			id: file.id,
			name: file.name,
			mimeType: file.mimeType,
			size: file.size,
			url: fileUrlForId(file.id),
			createdAt: file.createdAt,
		});
	}

	return filesById;
}

export function createChatTools(context: {
	filesBucket: R2Bucket;
	uid: string;
	messages: readonly UIMessage[];
	generatedFiles: StoredFile[];
}) {
	return {
		listChatFiles: tool({
			description: "List files uploaded or generated in this chat session.",
			inputSchema: z.object({}),
			execute: async () => {
				const files = [...collectChatFiles(context.messages, context.generatedFiles).values()];
				return { files };
			},
		}),

		readChatFile: tool({
			description: "Read the text contents of a text-based file stored in this chat session.",
			inputSchema: z.object({
				fileId: z.string().min(1),
			}),
			execute: async ({ fileId }) => {
				const summary = isValidFileId(fileId)
					? collectChatFiles(context.messages, context.generatedFiles).get(fileId)
					: undefined;
				if (!summary) {
					return { found: false, error: "file not found" };
				}
				const object = await context.filesBucket.get(r2KeyFor(context.uid, fileId), {
					range: { offset: 0, length: MAX_READABLE_TEXT_CHARS * 4 },
				});
				if (!object) {
					return { found: false, error: "file missing from storage" };
				}
				const mimeType = object.httpMetadata?.contentType ?? summary.mimeType;
				const name = object.customMetadata?.name ?? summary.name;
				if (!isReadableTextMediaType(mimeType)) {
					await object.body.cancel();
					return {
						found: true,
						id: summary.id,
						name,
						mimeType,
						size: object.size,
						error: "binary file cannot be decoded as UTF-8 text",
					};
				}
				const decoded = await object.text();
				const truncated =
					decoded.length > MAX_READABLE_TEXT_CHARS || object.size > MAX_READABLE_TEXT_CHARS * 4;
				return {
					found: true,
					id: summary.id,
					name,
					mimeType,
					size: object.size,
					truncated,
					content:
						decoded.length > MAX_READABLE_TEXT_CHARS
							? decoded.slice(0, MAX_READABLE_TEXT_CHARS).toWellFormed()
							: decoded,
				};
			},
		}),

		createTextFile: tool({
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
					createdAt: generatedFile.createdAt,
				};
			},
		}),
	};
}
