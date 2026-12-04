import { Data } from "effect";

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

export class InsufficientCreditsError extends Data.TaggedError("InsufficientCreditsError")<{
	readonly message: string;
}> {}

export class DependencyUnavailableError extends Data.TaggedError("DependencyUnavailableError")<{
	readonly message: string;
	readonly cause?: unknown;
}> {}

export class ConfigError extends Data.TaggedError("ConfigError")<{
	readonly message: string;
}> {}

export class DatabaseError extends Data.TaggedError("DatabaseError")<{
	readonly message: string;
	readonly cause?: unknown;
}> {}

export class StorageError extends Data.TaggedError("StorageError")<{
	readonly message: string;
	readonly cause?: unknown;
}> {}

export type AppError =
	| UnauthenticatedError
	| InvalidArgumentError
	| NotFoundError
	| MethodNotAllowedError
	| InsufficientCreditsError
	| DependencyUnavailableError
	| ConfigError
	| DatabaseError
	| StorageError;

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
		case "InsufficientCreditsError":
			return Response.json(
				{ error: { code: "resource-exhausted", message: error.message } },
				{ status: 402 },
			);
		case "DependencyUnavailableError":
			return Response.json(
				{ error: { code: "unavailable", message: error.message } },
				{ status: 503 },
			);
		case "ConfigError":
		case "DatabaseError":
		case "StorageError":
			return Response.json(
				{ error: { code: "internal", message: "internal server error" } },
				{ status: 500 },
			);
	}
}
