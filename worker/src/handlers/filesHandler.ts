import { Effect } from "effect";
import { z } from "zod";
import { InvalidArgumentError, NotFoundError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { ChatRepository } from "../repositories/chatRepository.ts";
import { ChatMediaService, fileUrlForId, MAX_FILE_BYTES } from "../services/chatMediaService.ts";
import type { AuthUser } from "../types/auth.ts";

const downloadFileBodySchema = z.object({
	fileId: z.string().trim().min(1),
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

		const bytes = yield* Effect.tryPromise({
			try: async () => new Uint8Array(await entry.arrayBuffer()),
			catch: () => new InvalidArgumentError({ message: "failed to read file bytes" }),
		});

		const mediaService = yield* ChatMediaService;
		const chatRepository = yield* ChatRepository;

		const stored = yield* mediaService.storeFile({
			uid: user.uid,
			chatId: null,
			name: (entry.name || "file").slice(0, 255),
			mimeType: entry.type || "application/octet-stream",
			bytes,
		});

		yield* chatRepository
			.insertFile(stored)
			.pipe(Effect.tapError(() => mediaService.deleteFiles([stored])));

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
		const { fileId } = yield* parseJsonBody(request, downloadFileBodySchema);
		const chatRepository = yield* ChatRepository;
		const fileRow = yield* chatRepository.getFileById(user.uid, fileId);
		if (!fileRow) {
			return yield* new NotFoundError({ message: "file not found" });
		}

		const mediaService = yield* ChatMediaService;
		const object = yield* mediaService.getFileObject(fileRow.r2Key);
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
}
