import { Schema } from "effect";

export class UnauthenticatedError extends Schema.TaggedError<
	UnauthenticatedError,
	{ readonly brand: unique symbol }
>()("UnauthenticatedError", {
	message: Schema.String,
}) {}

export class InvalidArgumentError extends Schema.TaggedError<
	InvalidArgumentError,
	{ readonly brand: unique symbol }
>()("InvalidArgumentError", {
	message: Schema.String,
}) {}

export class NotFoundError extends Schema.TaggedError<
	NotFoundError,
	{ readonly brand: unique symbol }
>()("NotFoundError", {
	message: Schema.String,
}) {}

export class MethodNotAllowedError extends Schema.TaggedError<
	MethodNotAllowedError,
	{ readonly brand: unique symbol }
>()("MethodNotAllowedError", {
	message: Schema.String,
}) {}

export class ResourceExhaustedError extends Schema.TaggedError<
	ResourceExhaustedError,
	{ readonly brand: unique symbol }
>()("ResourceExhaustedError", {
	message: Schema.String,
}) {}

export class UnavailableError extends Schema.TaggedError<
	UnavailableError,
	{ readonly brand: unique symbol }
>()("UnavailableError", {
	message: Schema.String,
}) {}

export class InternalError extends Schema.TaggedError<
	InternalError,
	{ readonly brand: unique symbol }
>()("InternalError", {
	message: Schema.String,
}) {}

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

export function errorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

export function isAppError(error: unknown): error is AppError {
	return (
		error instanceof UnauthenticatedError ||
		error instanceof InvalidArgumentError ||
		error instanceof NotFoundError ||
		error instanceof MethodNotAllowedError ||
		error instanceof ResourceExhaustedError ||
		error instanceof UnavailableError ||
		error instanceof InternalError
	);
}

export function toErrorResponse(error: AppError): Response {
	const { code, status } = ERROR_HTTP_MAP[error._tag];
	return Response.json({ error: { code, message: error.message } }, { status });
}
