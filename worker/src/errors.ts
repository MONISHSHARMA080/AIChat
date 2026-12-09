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

export function toErrorResponse(error: AppError): Response {
	switch (error._tag) {
		case "UnauthenticatedError":
			return Response.json(
				{ error: { code: "unauthenticated", message: error.message } },
				{ status: 401 },
			);
		case "InvalidArgumentError":
			return Response.json(
				{ error: { code: "invalid-argument", message: error.message } },
				{ status: 400 },
			);
		case "NotFoundError":
			return Response.json(
				{ error: { code: "not-found", message: error.message } },
				{ status: 404 },
			);
		case "MethodNotAllowedError":
			return Response.json(
				{ error: { code: "method-not-allowed", message: error.message } },
				{ status: 405 },
			);
		case "ResourceExhaustedError":
			return Response.json(
				{ error: { code: "resource-exhausted", message: error.message } },
				{ status: 402 },
			);
		case "UnavailableError":
			return Response.json(
				{ error: { code: "unavailable", message: error.message } },
				{ status: 503 },
			);
		case "InternalError":
			return Response.json(
				{ error: { code: "internal", message: error.message } },
				{ status: 500 },
			);
	}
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
