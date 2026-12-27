import { jsonSchema, tool } from "ai";
import { Effect, Option, Predicate, Schema } from "effect";
import {
	FileStorage,
	fileUrlForId,
	isReadableTextMediaType,
	MAX_FILE_BYTES,
	MAX_READABLE_TEXT_CHARS,
	type FileRow,
} from "../files/storage.ts";
import type { AppError } from "../platform/errors.ts";
import { ChatRepository } from "./repository.ts";
import {
	ChatSandbox,
	DEFAULT_BASH_TIMEOUT_MS,
	MAX_BASH_TIMEOUT_MS,
	MIN_BASH_TIMEOUT_MS,
} from "./sandbox.ts";

const MAX_GENERATED_FILES_PER_TURN = 10;
const MAX_BASH_COMMAND_CHARS = 16_000;
const MAX_BASH_CWD_CHARS = 512;

export type ChatToolRunner = <A>(
	effect: Effect.Effect<A, AppError, ChatRepository | FileStorage | ChatSandbox>,
) => Promise<A>;

interface ChatToolContext {
	uid: string;
	chatId: string;
	attachedFileIds: readonly string[];
	generatedFiles: FileRow[];
	runEffect: ChatToolRunner;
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

const runBashInputSchema = toToolInputSchema(
	Schema.Struct({
		command: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_BASH_COMMAND_CHARS)),
		cwd: Schema.optionalKey(
			Schema.NullOr(
				Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(MAX_BASH_CWD_CHARS)),
			),
		),
		timeoutMs: Schema.optionalKey(
			Schema.NullOr(
				Schema.Int.check(
					Schema.isBetween({ minimum: MIN_BASH_TIMEOUT_MS, maximum: MAX_BASH_TIMEOUT_MS }),
				),
			),
		),
	}),
);

function createListChatFilesTool(context: ChatToolContext) {
	return tool({
		description: "List files uploaded or generated in this chat session.",
		inputSchema: listChatFilesInputSchema,
		execute: () =>
			context.runEffect(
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
				}).pipe(Effect.withSpan("ChatTools.listChatFiles")),
			),
	});
}

function createReadChatFileTool(context: ChatToolContext) {
	return tool({
		description: "Read the text contents of a text-based file stored in this chat session.",
		inputSchema: readChatFileInputSchema,
		execute: ({ fileId }) =>
			context.runEffect(
				Effect.gen(function* () {
					const chats = yield* ChatRepository;
					const files = yield* FileStorage;
					const generated = context.generatedFiles.find((entry) => entry.id === fileId);
					const file =
						generated ??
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
					const maybeObject = yield* files.getFileObject(file.r2Key, {
						range: { offset: 0, length: MAX_READABLE_TEXT_CHARS * 4 },
					});
					if (Option.isNone(maybeObject)) {
						return { found: false, error: "file missing from storage" };
					}
					const decoded = yield* files.readTextObject(maybeObject.value, fileId);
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
				}).pipe(Effect.withSpan("ChatTools.readChatFile")),
			),
	});
}

function createTextFileTool(context: ChatToolContext) {
	return tool({
		description:
			"Create a downloadable text, markdown, JSON, CSV, or code file to include in the assistant response.",
		inputSchema: createTextFileInputSchema,
		execute: ({ name, mimeType, content }) =>
			context.runEffect(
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

					const files = yield* FileStorage;
					const generatedFile = yield* files.storeFile({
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
					};
				}).pipe(
					Effect.catchTag("InvalidArgumentError", (error) =>
						Effect.succeed({ created: false, error: error.message }),
					),
					Effect.withSpan("ChatTools.createTextFile"),
				),
			),
	});
}

function createRunBashTool(context: ChatToolContext) {
	return tool({
		description:
			"Run a bash command in an isolated Linux sandbox (default cwd is this chat's workspace directory under /workspace; timeout defaults to 30s, range 1s-60s). Each invocation runs in a fresh shell; files written in the workspace persist across calls within the sandbox.",
		inputSchema: runBashInputSchema,
		execute: ({ command, cwd, timeoutMs }, { abortSignal }) =>
			context.runEffect(
				Effect.gen(function* () {
					const sandbox = yield* ChatSandbox;
					return yield* sandbox
						.runBash({
							uid: context.uid,
							chatId: context.chatId,
							command,
							cwd: cwd ?? undefined,
							timeoutMs: timeoutMs ?? DEFAULT_BASH_TIMEOUT_MS,
							abortSignal,
						})
						.pipe(
							Effect.catchTag("InvalidArgumentError", (error) =>
								Effect.succeed({ error: error.message }),
							),
						);
				}).pipe(Effect.withSpan("ChatTools.runBash")),
			),
	});
}

export function createChatTools(context: ChatToolContext) {
	return {
		listChatFiles: createListChatFilesTool(context),
		readChatFile: createReadChatFileTool(context),
		createTextFile: createTextFileTool(context),
		runBash: createRunBashTool(context),
	};
}
