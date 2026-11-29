import { z } from "zod";
import { AppError } from "../errors.ts";
import { parseJsonBody } from "../http.ts";
import { getFileById, insertFile } from "../repositories/chatRepository.ts";
import {
	deleteFilesFromR2,
	fileUrlForId,
	MAX_FILE_BYTES,
	storeFileInR2,
} from "../services/chatMediaService.ts";
import type { AuthUser } from "../types/auth.ts";

const downloadFileBodySchema = z.object({
	fileId: z.string().trim().min(1),
});

export async function handleUploadFileRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	const contentLength = Number(request.headers.get("Content-Length"));
	if (Number.isFinite(contentLength) && contentLength > MAX_FILE_BYTES + 64 * 1024) {
		throw new AppError("invalid-argument", "file exceeds maximum byte size");
	}

	let formData: FormData;
	try {
		formData = await request.formData();
	} catch {
		throw new AppError("invalid-argument", "expected multipart form data");
	}

	const entry = formData.get("file");
	if (!(entry instanceof File)) {
		throw new AppError("invalid-argument", "missing file field");
	}
	if (entry.size === 0) {
		throw new AppError("invalid-argument", "empty file");
	}
	if (entry.size > MAX_FILE_BYTES) {
		throw new AppError("invalid-argument", "file exceeds maximum byte size");
	}

	const bytes = new Uint8Array(await entry.arrayBuffer());
	const stored = await storeFileInR2({
		filesBucket: env.FILES_BUCKET,
		uid: user.uid,
		chatId: null,
		name: (entry.name || "file").slice(0, 255),
		mimeType: entry.type || "application/octet-stream",
		bytes,
	});

	try {
		await insertFile(env.DB, stored);
	} catch (error) {
		await deleteFilesFromR2(env.FILES_BUCKET, [stored]);
		throw error;
	}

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
}

export async function handleDownloadFileRequest(
	request: Request,
	env: Env,
	user: AuthUser,
): Promise<Response> {
	const { fileId } = await parseJsonBody(request, downloadFileBodySchema);
	const fileRow = await getFileById(env.DB, user.uid, fileId);
	if (!fileRow) {
		throw new AppError("not-found", "file not found");
	}

	const object = await env.FILES_BUCKET.get(fileRow.r2Key);
	if (!object) {
		throw new AppError("not-found", "file not found");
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
}
