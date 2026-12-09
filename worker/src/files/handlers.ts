import { Effect, Schema } from "effect";
import type { AuthUser } from "../auth/firebase.ts";
import { InvalidArgumentError, NotFoundError } from "../platform/errors.ts";
import { parseJsonBody } from "../platform/http.ts";
import {
	deleteFiles,
	fileUrlForId,
	getFileById,
	getFileObject,
	insertFile,
	MAX_FILE_BYTES,
	storeFile,
} from "./storage.ts";

const downloadFileBodySchema = Schema.Struct({
	fileId: Schema.Trim.check(Schema.isMinLength(1)),
});

export const handleUploadFileRequest = Effect.fn("handleUploadFileRequest")(function* (
	request: Request,
	user: AuthUser,
) {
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

	const bytes = yield* Effect.tryPromise({
		try: async () => new Uint8Array(await entry.arrayBuffer()),
		catch: () => new InvalidArgumentError({ message: "failed to read file bytes" }),
	});

	const stored = yield* storeFile({
		uid: user.uid,
		chatId: null,
		name: (entry.name || "file").slice(0, 255),
		mimeType: entry.type || "application/octet-stream",
		bytes,
	});

	yield* insertFile(stored).pipe(Effect.tapError(() => deleteFiles([stored])));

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

export const handleDownloadFileRequest = Effect.fn("handleDownloadFileRequest")(function* (
	request: Request,
	user: AuthUser,
) {
	const { fileId } = yield* parseJsonBody(request, downloadFileBodySchema);
	const fileRow = yield* getFileById(user.uid, fileId);
	if (!fileRow) {
		return yield* new NotFoundError({ message: "file not found" });
	}

	const object = yield* getFileObject(fileRow.r2Key);
	if (!object) {
		return yield* new NotFoundError({ message: "file not found" });
	}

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
