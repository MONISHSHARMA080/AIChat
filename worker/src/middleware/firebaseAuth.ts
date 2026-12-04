import { Context, Effect, Layer } from "effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";
import { REQUEST_TIMEOUT_MS, requireEnvValue, WorkerEnv } from "../env.ts";
import { type ConfigError, DependencyUnavailableError, UnauthenticatedError } from "../errors.ts";
import type { AuthUser } from "../types/auth.ts";

const FIREBASE_JWKS_URL =
	"https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const JWKS_REFRESH_COOLDOWN_MS = 60_000;
const AUTH_CLOCK_SKEW_SECONDS = 60;

interface FirebaseJwtPayload extends JWTPayload {
	auth_time?: number;
	email?: string;
	email_verified?: boolean;
	name?: string;
	picture?: string;
	phone_number?: string;
	firebase?: {
		sign_in_provider?: string;
	};
}

const firebaseJwks = createRemoteJWKSet(new URL(FIREBASE_JWKS_URL), {
	timeoutDuration: REQUEST_TIMEOUT_MS,
	cooldownDuration: JWKS_REFRESH_COOLDOWN_MS,
});

function extractBearerToken(request: Request): Effect.Effect<string, UnauthenticatedError> {
	const authorizationHeader = request.headers.get("Authorization")?.trim() ?? "";
	if (authorizationHeader.slice(0, 7).toLowerCase() === "bearer ") {
		const token = authorizationHeader.slice(7).trim();
		if (token) {
			return Effect.succeed(token);
		}
	}
	return Effect.fail(new UnauthenticatedError({ message: "sign in required" }));
}

function verifyFirebaseToken(
	token: string,
	firebaseProjectId: string,
): Effect.Effect<FirebaseJwtPayload, UnauthenticatedError | DependencyUnavailableError> {
	return Effect.tryPromise({
		try: () =>
			jwtVerify<FirebaseJwtPayload>(token, firebaseJwks, {
				algorithms: ["RS256"],
				audience: firebaseProjectId,
				issuer: `https://securetoken.google.com/${firebaseProjectId}`,
				requiredClaims: ["exp", "iat", "sub", "auth_time"],
				clockTolerance: AUTH_CLOCK_SKEW_SECONDS,
			}),
		catch: (cause) => cause,
	}).pipe(
		Effect.map((verified) => verified.payload),
		Effect.catch((cause) =>
			Effect.gen(function* () {
				const isJwksFailure =
					!(cause instanceof errors.JOSEError) ||
					cause instanceof errors.JWKSTimeout ||
					cause instanceof errors.JWKSInvalid ||
					cause instanceof errors.JWKInvalid ||
					cause.code === "ERR_JOSE_GENERIC";
				if (isJwksFailure) {
					yield* Effect.logError("firebase_jwks_error", {
						error: cause instanceof Error ? cause.message : String(cause),
					});
					return yield* new DependencyUnavailableError({
						message: "could not load auth signing keys",
						cause,
					});
				}
				return yield* new UnauthenticatedError({ message: "invalid auth token" });
			}),
		),
	);
}

export class FirebaseAuth extends Context.Service<
	FirebaseAuth,
	{
		readonly authenticateRequest: (
			request: Request,
		) => Effect.Effect<AuthUser, UnauthenticatedError | DependencyUnavailableError | ConfigError>;
	}
>()("FirebaseAuth") {
	static readonly layer = Layer.effect(
		FirebaseAuth,
		Effect.gen(function* () {
			const env = yield* WorkerEnv;

			return {
				authenticateRequest: Effect.fn("FirebaseAuth.authenticateRequest")(function* (
					request: Request,
				) {
					const firebaseProjectId = yield* requireEnvValue(
						env.FIREBASE_PROJECT_ID,
						"FIREBASE_PROJECT_ID",
					);
					const token = yield* extractBearerToken(request);
					const payload = yield* verifyFirebaseToken(token, firebaseProjectId);

					const nowSeconds = Math.floor(Date.now() / 1000);
					const uid = typeof payload.sub === "string" ? payload.sub : "";
					if (!uid) {
						return yield* new UnauthenticatedError({ message: "invalid auth token subject" });
					}
					if (payload.iat === undefined || payload.iat > nowSeconds + AUTH_CLOCK_SKEW_SECONDS) {
						return yield* new UnauthenticatedError({ message: "invalid auth token issue time" });
					}
					if (
						typeof payload.auth_time !== "number" ||
						payload.auth_time > nowSeconds + AUTH_CLOCK_SKEW_SECONDS
					) {
						return yield* new UnauthenticatedError({
							message: "invalid auth token authentication time",
						});
					}

					const provider = payload.firebase?.sign_in_provider ?? "unknown";
					return {
						uid,
						email: payload.email ?? null,
						displayName: payload.name ?? null,
						photoUrl: payload.picture ?? null,
						phoneNumber: payload.phone_number ?? null,
						provider,
						emailVerified: payload.email_verified === true,
						isAnonymous: provider === "anonymous",
					};
				}),
			};
		}),
	);
}
