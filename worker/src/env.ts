import { Context, Effect } from "effect";
import { InternalError } from "./errors.ts";
import { logEvent } from "./logger.ts";

export const REQUEST_TIMEOUT_MS = 15_000;

export class CloudflareEnv extends Context.Service<CloudflareEnv, Env>()("aichat/CloudflareEnv") {}

export class WorkerExecutionContext extends Context.Service<
	WorkerExecutionContext,
	Pick<ExecutionContext, "waitUntil">
>()("aichat/WorkerExecutionContext") {}

type StringEnvKey = {
	[K in keyof Env]: Env[K] extends string | undefined ? K : never;
}[keyof Env];

export interface RevenueCatConfig {
	projectId: string;
	coinCode: string;
	secretApiKey: string;
}

export interface BillingConfig extends RevenueCatConfig {
	usdPerCoin: number;
}

export function requireEnv(
	name: StringEnvKey,
): Effect.Effect<string, InternalError, CloudflareEnv> {
	return Effect.gen(function* () {
		const env = yield* CloudflareEnv;
		const value = env[name];
		const trimmed = typeof value === "string" ? value.trim() : "";
		if (!trimmed) {
			logEvent("error", "invalid_environment", { missing: name });
			return yield* new InternalError({ message: "server misconfigured" });
		}
		return trimmed;
	});
}

function parsePositiveNumber(
	name: StringEnvKey,
	fallback?: number,
): Effect.Effect<number, InternalError, CloudflareEnv> {
	return Effect.gen(function* () {
		const env = yield* CloudflareEnv;
		const value = env[name];
		const raw = typeof value === "string" ? value.trim() : "";
		if (!raw && fallback !== undefined) {
			return fallback;
		}
		const parsed = Number(raw);
		if (!Number.isFinite(parsed) || parsed <= 0) {
			logEvent("error", "invalid_environment", { invalid: name });
			return yield* new InternalError({ message: "server misconfigured" });
		}
		return parsed;
	});
}

export function getModelCatalogConfig(): Effect.Effect<
	{ cacheTtlHours: number; logoBaseUrl: string },
	InternalError,
	CloudflareEnv
> {
	return Effect.gen(function* () {
		const env = yield* CloudflareEnv;
		const cacheTtlHours = yield* parsePositiveNumber("MODEL_CACHE_TTL_HOURS", 6);
		return {
			cacheTtlHours,
			logoBaseUrl: env.LOGO_BASE_URL ?? "",
		};
	});
}

export function getRevenueCatConfig(): Effect.Effect<
	RevenueCatConfig,
	InternalError,
	CloudflareEnv
> {
	return Effect.gen(function* () {
		const env = yield* CloudflareEnv;
		const projectId = yield* requireEnv("REVENUECAT_PROJECT_ID");
		const secretApiKey = yield* requireEnv("REVENUECAT_SECRET_API_KEY");
		return {
			projectId,
			coinCode: env.REVENUECAT_COIN_CODE?.trim() || "COIN",
			secretApiKey,
		};
	});
}

export function getBillingConfig(): Effect.Effect<BillingConfig, InternalError, CloudflareEnv> {
	return Effect.gen(function* () {
		const revenueCat = yield* getRevenueCatConfig();
		const usdPerCoin = yield* parsePositiveNumber("USD_PER_COIN");
		return { ...revenueCat, usdPerCoin };
	});
}
