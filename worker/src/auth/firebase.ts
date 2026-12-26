import { Context, DateTime, Effect, Layer, Schema } from "effect";
import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { CloudflareEnv, REQUEST_TIMEOUT_MS, requireEnv } from "../platform/env.ts";
import {
	errorMessage,
	type InternalError,
	UnauthenticatedError,
	UnavailableError,
} from "../platform/errors.ts";

const FIREBASE_JWKS_URL =
	"https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const JWKS_REFRESH_COOLDOWN_MS = 60_000;
const AUTH_CLOCK_SKEW_SECONDS = 60;

export interface AuthUser {
	uid: string;
	email: string | null;
	displayName: string | null;
	photoUrl: string | null;
	phoneNumber: string | null;
	provider: string;
	emailVerified: boolean;
	isAnonymous: boolean;
}

class FirebaseJwksError extends Schema.TaggedError<
	FirebaseJwksError,
	{ readonly brand: unique symbol }
>()("FirebaseJwksError", {
	detail: Schema.String,
}) {}

const firebaseJwtPayloadSchema = Schema.Struct({
	sub: Schema.NonEmptyString,
	iat: Schema.Finite,
	auth_time: Schema.Finite,
	email: Schema.optional(Schema.String),
	email_verified: Schema.optional(Schema.Boolean),
	name: Schema.optional(Schema.String),
	picture: Schema.optional(Schema.String),
	phone_number: Schema.optional(Schema.String),
	firebase: Schema.optional(
		Schema.Struct({
			sign_in_provider: Schema.optional(Schema.String),
		}),
	),
});

const decodeFirebaseJwtPayload = Schema.decodeUnknownEffect(firebaseJwtPayloadSchema);

const firebaseJwks = createRemoteJWKSet(new URL(FIREBASE_JWKS_URL), {
	timeoutDuration: REQUEST_TIMEOUT_MS,
	cooldownDuration: JWKS_REFRESH_COOLDOWN_MS,
});

const verifyFirebaseToken = Effect.fnUntraced(function* (token: string, firebaseProjectId: string) {
	const rawPayload = yield* Effect.tryPromise({
		try: async (): Promise<unknown> => {
			const verified = await jwtVerify(token, firebaseJwks, {
				algorithms: ["RS256"],
				audience: firebaseProjectId,
				issuer: `https://securetoken.google.com/${firebaseProjectId}`,
				requiredClaims: ["exp", "iat", "sub", "auth_time"],
				clockTolerance: AUTH_CLOCK_SKEW_SECONDS,
			});
			return verified.payload;
		},
		catch: (error) => {
			const isJwksError =
				!(error instanceof errors.JOSEError) ||
				error instanceof errors.JWKSTimeout ||
				error instanceof errors.JWKSInvalid ||
				error instanceof errors.JWKInvalid ||
				error.code === "ERR_JOSE_GENERIC";
			if (isJwksError) {
				return new FirebaseJwksError({ detail: errorMessage(error) });
			}
			return new UnauthenticatedError({ message: "invalid auth token" });
		},
	}).pipe(
		Effect.catchTag("FirebaseJwksError", ({ detail }) =>
			Effect.logError("firebase_jwks_error").pipe(
				Effect.annotateLogs({ error: detail }),
				Effect.andThen(
					Effect.fail(new UnavailableError({ message: "could not load auth signing keys" })),
				),
			),
		),
	);

	return yield* decodeFirebaseJwtPayload(rawPayload).pipe(
		Effect.mapError(() => new UnauthenticatedError({ message: "invalid auth token" })),
	);
});

export class FirebaseAuth extends Context.Service<
	FirebaseAuth,
	{
		readonly authenticateRequest: (
			request: Request,
		) => Effect.Effect<AuthUser, InternalError | UnauthenticatedError | UnavailableError>;
	}
>()("aichat/auth/FirebaseAuth") {
	static readonly layer = Layer.effect(
		FirebaseAuth,
		Effect.gen(function* () {
			const env = yield* CloudflareEnv;

			const authenticateRequest = Effect.fn("FirebaseAuth.authenticateRequest")(function* (
				request: Request,
			) {
				const firebaseProjectId = yield* requireEnv("FIREBASE_PROJECT_ID").pipe(
					Effect.provideService(CloudflareEnv, env),
				);
				const authorizationHeader = request.headers.get("Authorization")?.trim() ?? "";
				const token =
					authorizationHeader.slice(0, 7).toLowerCase() === "bearer "
						? authorizationHeader.slice(7).trim()
						: "";
				if (!token) {
					return yield* new UnauthenticatedError({ message: "sign in required" });
				}

				const payload = yield* verifyFirebaseToken(token, firebaseProjectId);
				const nowSeconds = Math.floor(DateTime.toEpochMillis(yield* DateTime.now) / 1000);
				if (payload.iat > nowSeconds + AUTH_CLOCK_SKEW_SECONDS) {
					return yield* new UnauthenticatedError({ message: "invalid auth token issue time" });
				}
				if (payload.auth_time > nowSeconds + AUTH_CLOCK_SKEW_SECONDS) {
					return yield* new UnauthenticatedError({
						message: "invalid auth token authentication time",
					});
				}

				const provider = payload.firebase?.sign_in_provider ?? "unknown";
				return {
					uid: payload.sub,
					email: payload.email ?? null,
					displayName: payload.name ?? null,
					photoUrl: payload.picture ?? null,
					phoneNumber: payload.phone_number ?? null,
					provider,
					emailVerified: payload.email_verified === true,
					isAnonymous: provider === "anonymous",
				} satisfies AuthUser;
			});

			return FirebaseAuth.of({ authenticateRequest });
		}),
	);
}
