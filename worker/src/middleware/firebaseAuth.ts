import { Context, Effect, Layer } from "effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";
import { CloudflareEnv, REQUEST_TIMEOUT_MS, requireEnv } from "../env.ts";
import { InternalError, UnauthenticatedError, UnavailableError } from "../errors.ts";
import { logEvent } from "../logger.ts";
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

function verifyFirebaseToken(
	token: string,
	firebaseProjectId: string,
): Effect.Effect<FirebaseJwtPayload, UnauthenticatedError | UnavailableError> {
	return Effect.tryPromise({
		try: async () => {
			const verified = await jwtVerify<FirebaseJwtPayload>(token, firebaseJwks, {
				algorithms: ["RS256"],
				audience: firebaseProjectId,
				issuer: `https://securetoken.google.com/${firebaseProjectId}`,
				requiredClaims: ["exp", "iat", "sub", "auth_time"],
				clockTolerance: AUTH_CLOCK_SKEW_SECONDS,
			});
			return verified.payload;
		},
		catch: (error): UnauthenticatedError | UnavailableError => {
			const isJwksError =
				!(error instanceof errors.JOSEError) ||
				error instanceof errors.JWKSTimeout ||
				error instanceof errors.JWKSInvalid ||
				error instanceof errors.JWKInvalid ||
				error.code === "ERR_JOSE_GENERIC";
			if (isJwksError) {
				logEvent("error", "firebase_jwks_error", {
					error: error instanceof Error ? error.message : String(error),
				});
				return new UnavailableError({ message: "could not load auth signing keys" });
			}
			return new UnauthenticatedError({ message: "invalid auth token" });
		},
	});
}

export class FirebaseAuth extends Context.Service<
	FirebaseAuth,
	{
		readonly authenticateRequest: (
			request: Request,
		) => Effect.Effect<AuthUser, UnauthenticatedError | UnavailableError | InternalError>;
	}
>()("aichat/FirebaseAuth") {}

export const FirebaseAuthLive = Layer.succeed(FirebaseAuth, {
	authenticateRequest: Effect.fn("FirebaseAuth.authenticateRequest")(function* (request: Request) {
		const env = yield* CloudflareEnv;
		const firebaseProjectId = yield* requireEnv(env.FIREBASE_PROJECT_ID, "FIREBASE_PROJECT_ID");
		const authorizationHeader = request.headers.get("Authorization")?.trim() ?? "";
		const token =
			authorizationHeader.slice(0, 7).toLowerCase() === "bearer "
				? authorizationHeader.slice(7).trim()
				: "";
		if (!token) {
			return yield* new UnauthenticatedError({ message: "sign in required" });
		}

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
});
