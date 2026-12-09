import { Effect } from "effect";
import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";
import { REQUEST_TIMEOUT_MS, requireEnv } from "../platform/env.ts";
import { UnauthenticatedError, UnavailableError } from "../platform/errors.ts";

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

const verifyFirebaseToken = Effect.fnUntraced(function* (
	token: string,
	firebaseProjectId: string,
): Effect.fn.Return<FirebaseJwtPayload, UnauthenticatedError | UnavailableError> {
	return yield* Effect.tryPromise({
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
		catch: (error) => error,
	}).pipe(
		Effect.catch((error): Effect.Effect<never, UnauthenticatedError | UnavailableError> => {
			const isJwksError =
				!(error instanceof errors.JOSEError) ||
				error instanceof errors.JWKSTimeout ||
				error instanceof errors.JWKSInvalid ||
				error instanceof errors.JWKInvalid ||
				error.code === "ERR_JOSE_GENERIC";
			if (isJwksError) {
				return Effect.logError("firebase_jwks_error").pipe(
					Effect.annotateLogs({
						error: error instanceof Error ? error.message : String(error),
					}),
					Effect.andThen(
						Effect.fail(new UnavailableError({ message: "could not load auth signing keys" })),
					),
				);
			}
			return Effect.fail(new UnauthenticatedError({ message: "invalid auth token" }));
		}),
	);
});

export const authenticateRequest = Effect.fn("authenticateRequest")(function* (request: Request) {
	const firebaseProjectId = yield* requireEnv("FIREBASE_PROJECT_ID");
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
	const authUser: AuthUser = {
		uid,
		email: payload.email ?? null,
		displayName: payload.name ?? null,
		photoUrl: payload.picture ?? null,
		phoneNumber: payload.phone_number ?? null,
		provider,
		emailVerified: payload.email_verified === true,
		isAnonymous: provider === "anonymous",
	};
	return authUser;
});
