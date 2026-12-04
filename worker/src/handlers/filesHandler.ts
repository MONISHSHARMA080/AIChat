import { Effect, Option, Schema } from "effect";
import { InvalidArgumentError, NotFoundError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import { ChatMediaService, fileUrlForId, MAX_FILE_BYTES } from "../services/chatMediaService.ts";
import type { AuthUser } from "../types/auth.ts";

const DownloadFileBodySchema = Schema.Struct({
	fileId: Schema.Trim.pipe(Schema.check(Schema.isMinLength(1))),
});

export function handleUploadFileRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		const contentLength = Number(request.headers.get("Content-Length"));
		if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES + 64 * 1024) {
			return yield* new InvalidArgumentError({ message: "file exceeds maximum byte size" });
		}

		const formData = yield* Effect.tryPromise({
			try: () => request.formData(),
			catch: () => new InvalidArgumentError({ message: "expected multipart form data" }),
		});

		const entry = formData.get("file");
		if (!(entry instanceof File)) {
			return yield* new InvalidArgumentError({ message: "missing file field" });
		}
		if (entry.size === 0) {
			return yield* new InvalidArgumentError({ message: "empty file" });
		}
		if (entry.size > MAX_FILE_BYTES) {
			return yield* new InvalidArgumentError({ message: "file exceeds maximum byte size" });
		}

		const arrayBuffer = yield* Effect.tryPromise({
			try: () => entry.arrayBuffer(),
			catch: () => new InvalidArgumentError({ message: "failed to read file bytes" }),
		});
		const bytes = new Uint8Array(arrayBuffer);

		const media = yield* ChatMediaService;
		const chats = yield* ChatRepository;
		const stored = yield* media.storeFile({
			uid: user.uid,
			chatId: null,
			name: (entry.name || "file").slice(0, 255),
			mimeType: entry.type || "application/octet-stream",
			bytes,
		});

		yield* chats.insertFile(stored).pipe(Effect.onError(() => media.deleteFiles([stored])));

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
	});
}

export function handleDownloadFileRequest(request: Request, user: AuthUser) {
	return Effect.gen(function* () {
		const { fileId } = yield* parseJsonBody(request, DownloadFileBodySchema);
		const chats = yield* ChatRepository;
		const media = yield* ChatMediaService;
		const fileRow = yield* chats.requireFileById(user.uid, fileId);
		const maybeObject = yield* media.getFileObject(fileRow.r2Key);
		if (Option.isNone(maybeObject)) {
			return yield* new NotFoundError({ message: "file not found" });
		}
		const object = maybeObject.value;

		const headers = new Headers({
			"Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(fileRow.name.toWellFormed())}`,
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
	});
}
