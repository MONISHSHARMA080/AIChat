import { Cause, Data, Option } from "effect";
import { logEvent } from "./logger.ts";

export class UnauthenticatedError extends Data.TaggedError("UnauthenticatedError")<{
	readonly message: string;
}> {}

export class InvalidArgumentError extends Data.TaggedError("InvalidArgumentError")<{
	readonly message: string;
}> {}

export class NotFoundError extends Data.TaggedError("NotFoundError")<{
	readonly message: string;
}> {}

export class MethodNotAllowedError extends Data.TaggedError("MethodNotAllowedError")<{
	readonly message: string;
}> {}

export class ResourceExhaustedError extends Data.TaggedError("ResourceExhaustedError")<{
	readonly message: string;
}> {}

export class UnavailableError extends Data.TaggedError("UnavailableError")<{
	readonly message: string;
}> {}

export class InternalError extends Data.TaggedError("InternalError")<{
	readonly message: string;
}> {}

export type AppError =
	| UnauthenticatedError
	| InvalidArgumentError
	| NotFoundError
	| MethodNotAllowedError
	| ResourceExhaustedError
	| UnavailableError
	| InternalError;

const ERROR_HTTP_MAP: Record<AppError["_tag"], { code: string; status: number }> = {
	UnauthenticatedError: { code: "unauthenticated", status: 401 },
	InvalidArgumentError: { code: "invalid-argument", status: 400 },
	NotFoundError: { code: "not-found", status: 404 },
	MethodNotAllowedError: { code: "method-not-allowed", status: 405 },
	ResourceExhaustedError: { code: "resource-exhausted", status: 402 },
	UnavailableError: { code: "unavailable", status: 503 },
	InternalError: { code: "internal", status: 500 },
};

export function toErrorResponse(error: AppError): Response {
	const { code, status } = ERROR_HTTP_MAP[error._tag];
	return Response.json({ error: { code, message: error.message } }, { status });
}

export function causeToErrorResponse(cause: Cause.Cause<AppError>): Response {
	const errorOption = Cause.findErrorOption(cause);
	if (Option.isSome(errorOption)) {
		return toErrorResponse(errorOption.value);
	}
	logEvent("error", "unhandled_worker_error", {
		error: Cause.pretty(cause),
	});
	return Response.json(
		{ error: { code: "internal", message: "internal server error" } },
		{ status: 500 },
	);
}
