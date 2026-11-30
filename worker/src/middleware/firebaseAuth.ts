import { createRemoteJWKSet, errors, jwtVerify, type JWTPayload } from "jose";
import { REQUEST_TIMEOUT_MS, requireEnv } from "../env.ts";
import { AppError } from "../errors.ts";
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

function extractBearerToken(request: Request): string {
	const authorizationHeader = request.headers.get("Authorization")?.trim() ?? "";
	if (authorizationHeader.slice(0, 7).toLowerCase() === "bearer ") {
		const token = authorizationHeader.slice(7).trim();
		if (token) {
			return token;
		}
	}
	throw new AppError("unauthenticated", "sign in required");
}

export async function authenticateRequest(request: Request, env: Env): Promise<AuthUser> {
	const firebaseProjectId = requireEnv(env.FIREBASE_PROJECT_ID, "FIREBASE_PROJECT_ID");
	const token = extractBearerToken(request);

	let payload: FirebaseJwtPayload;
	try {
		const verified = await jwtVerify<FirebaseJwtPayload>(token, firebaseJwks, {
			algorithms: ["RS256"],
			audience: firebaseProjectId,
			issuer: `https://securetoken.google.com/${firebaseProjectId}`,
			requiredClaims: ["exp", "iat", "sub", "auth_time"],
			clockTolerance: AUTH_CLOCK_SKEW_SECONDS,
		});
		payload = verified.payload;
	} catch (error) {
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
			throw new AppError("unavailable", "could not load auth signing keys");
		}
		throw new AppError("unauthenticated", "invalid auth token");
	}

	const nowSeconds = Math.floor(Date.now() / 1000);
	const uid = typeof payload.sub === "string" ? payload.sub : "";
	if (!uid) {
		throw new AppError("unauthenticated", "invalid auth token subject");
	}
	if (payload.iat === undefined || payload.iat > nowSeconds + AUTH_CLOCK_SKEW_SECONDS) {
		throw new AppError("unauthenticated", "invalid auth token issue time");
	}
	if (
		typeof payload.auth_time !== "number" ||
		payload.auth_time > nowSeconds + AUTH_CLOCK_SKEW_SECONDS
	) {
		throw new AppError("unauthenticated", "invalid auth token authentication time");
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
}
