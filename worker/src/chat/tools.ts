import { jsonSchema, tool } from "ai";
import { Effect, Predicate, Schema } from "effect";
import {
	fileUrlForId,
	getFileObject,
	isReadableTextMediaType,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
	storeFile,
	type FileRow,
} from "../files/storage.ts";
import { errorMessage, InternalError } from "../platform/errors.ts";
import { runAgentEffect } from "../platform/runtime.ts";
import { getChatFileById, getChatFilesMetadata } from "./repository.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;

interface ChatToolContext {
	env: Env;
	ctx: Pick<ExecutionContext, "waitUntil">;
	uid: string;
	chatId: string;
	attachedFileIds: readonly string[];
	generatedFiles: FileRow[];
}

function toToolInputSchema<S extends Schema.Decoder<unknown>>(schema: S) {
	return Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema));
}

const listChatFilesInputSchema = jsonSchema<Record<string, never>>(
	{
		type: "object",
		properties: {},
		additionalProperties: false,
	},
	{
		validate: (value) =>
			Predicate.isObject(value) && Object.keys(value).length === 0
				? { success: true, value: {} }
				: { success: false, error: new Error("Expected an empty object") },
	},
);

const readChatFileInputSchema = toToolInputSchema(
	Schema.Struct({
		fileId: Schema.NonEmptyString,
	}),
);

const createTextFileInputSchema = toToolInputSchema(
	Schema.Struct({
		name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(255)),
		mimeType: Schema.NonEmptyString.pipe(Schema.withDecodingDefault(Effect.succeed("text/plain"))),
		content: Schema.NonEmptyString,
	}),
);

function createListChatFilesTool(context: ChatToolContext) {
	return tool({
		description: "List files uploaded or generated in this chat session.",
		inputSchema: listChatFilesInputSchema,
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
				context.ctx,
			),
	});
}

function createReadChatFileTool(context: ChatToolContext) {
	return tool({
		description: "Read the text contents of a text-based file stored in this chat session.",
		inputSchema: readChatFileInputSchema,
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
						catch: errorMessage,
					}).pipe(
						Effect.tapError((error) =>
							Effect.logError("r2_text_read_failed").pipe(Effect.annotateLogs({ fileId, error })),
						),
						Effect.mapError(() => new InternalError({ message: "failed to read file" })),
					);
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
				context.ctx,
			),
	});
}

function createTextFileTool(context: ChatToolContext) {
	return tool({
		description:
			"Create a downloadable text, markdown, JSON, CSV, or code file to include in the assistant response.",
		inputSchema: createTextFileInputSchema,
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
				context.ctx,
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
