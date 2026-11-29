import { createRemoteJWKSet, errors, jwtVerify } from "jose";
import { AppError, REQUEST_TIMEOUT_MS, requireEnv } from "../http.ts";

const FIREBASE_JWKS_URL =
	"https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com";
const AUTH_CLOCK_SKEW_SECONDS = 60;

const firebaseJwks = createRemoteJWKSet(new URL(FIREBASE_JWKS_URL), {
	timeoutDuration: REQUEST_TIMEOUT_MS,
	cooldownDuration: 60_000,
});

function extractBearerToken(request: Request): string {
	const header = request.headers.get("Authorization")?.trim() ?? "";
	if (header.slice(0, 7).toLowerCase() === "bearer ") {
		const token = header.slice(7).trim();
		if (token) {
			return token;
		}
	}
	throw new AppError("unauthenticated", "sign in required");
}

export async function authenticateRequest(request: Request, env: Env): Promise<string> {
	const projectId = requireEnv(env.FIREBASE_PROJECT_ID, "FIREBASE_PROJECT_ID");
	const token = extractBearerToken(request);

	try {
		const { payload } = await jwtVerify<{ auth_time?: unknown }>(token, firebaseJwks, {
			algorithms: ["RS256"],
			audience: projectId,
			issuer: `https://securetoken.google.com/${projectId}`,
			requiredClaims: ["exp", "iat", "sub", "auth_time"],
			clockTolerance: AUTH_CLOCK_SKEW_SECONDS,
		});

		const maxTime = Math.floor(Date.now() / 1000) + AUTH_CLOCK_SKEW_SECONDS;
		const uid = typeof payload.sub === "string" ? payload.sub : "";
		if (
			!uid ||
			typeof payload.iat !== "number" ||
			payload.iat > maxTime ||
			typeof payload.auth_time !== "number" ||
			payload.auth_time > maxTime
		) {
			throw new AppError("unauthenticated", "invalid auth token");
		}
		return uid;
	} catch (error) {
		if (error instanceof AppError) {
			throw error;
		}
		const isJwksError =
			!(error instanceof errors.JOSEError) ||
			error instanceof errors.JWKSTimeout ||
			error instanceof errors.JWKSInvalid ||
			error instanceof errors.JWKInvalid ||
			error.code === "ERR_JOSE_GENERIC";
		if (isJwksError) {
			console.error(
				JSON.stringify({
					event: "firebase_jwks_error",
					error: error instanceof Error ? error.message : String(error),
				}),
			);
			throw new AppError("unavailable", "could not load auth signing keys");
		}
		throw new AppError("unauthenticated", "invalid auth token");
	}
}
