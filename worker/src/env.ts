import { Context, Effect } from "effect";
import { ConfigError } from "./errors.ts";

export const REQUEST_TIMEOUT_MS = 15_000;

export class WorkerEnv extends Context.Service<WorkerEnv, Env>()("WorkerEnv") {}

export class WorkerExecutionContext extends Context.Service<
	WorkerExecutionContext,
	Pick<ExecutionContext, "waitUntil">
>()("WorkerExecutionContext") {}

export interface RevenueCatConfig {
	readonly projectId: string;
	readonly coinCode: string;
	readonly secretApiKey: string;
}

export interface BillingConfig extends RevenueCatConfig {
	readonly usdPerCoin: number;
}

export interface ModelCatalogConfig {
	readonly cacheTtlHours: number;
	readonly logoBaseUrl: string;
}

export function requireEnvValue(
	value: string | undefined,
	name: string,
): Effect.Effect<string, ConfigError> {
	return Effect.gen(function* () {
		const trimmed = value?.trim() ?? "";
		if (!trimmed) {
			yield* Effect.logError("invalid_environment", { missing: name });
			return yield* new ConfigError({ message: "server misconfigured" });
		}
		return trimmed;
	});
}

function parsePositiveNumber(
	value: string | undefined,
	name: string,
	fallback?: number,
): Effect.Effect<number, ConfigError> {
	return Effect.gen(function* () {
		const raw = value?.trim() ?? "";
		if (!raw && fallback !== undefined) {
			return fallback;
		}
		const parsed = Number(raw);
		if (!Number.isFinite(parsed) || parsed <= 0) {
			yield* Effect.logError("invalid_environment", { invalid: name });
			return yield* new ConfigError({ message: "server misconfigured" });
		}
		return parsed;
	});
}

export function getModelCatalogConfig(env: Env): Effect.Effect<ModelCatalogConfig, ConfigError> {
	return parsePositiveNumber(env.MODEL_CACHE_TTL_HOURS, "MODEL_CACHE_TTL_HOURS", 6).pipe(
		Effect.map((cacheTtlHours) => ({
			cacheTtlHours,
			logoBaseUrl: env.LOGO_BASE_URL ?? "",
		})),
	);
}

export function getRevenueCatConfig(env: Env): Effect.Effect<RevenueCatConfig, ConfigError> {
	return Effect.gen(function* () {
		const projectId = yield* requireEnvValue(env.REVENUECAT_PROJECT_ID, "REVENUECAT_PROJECT_ID");
		const secretApiKey = yield* requireEnvValue(
			env.REVENUECAT_SECRET_API_KEY,
			"REVENUECAT_SECRET_API_KEY",
		);
		return {
			projectId,
			coinCode: env.REVENUECAT_COIN_CODE?.trim() || "COIN",
			secretApiKey,
		};
	});
}

export function getBillingConfig(env: Env): Effect.Effect<BillingConfig, ConfigError> {
	return Effect.gen(function* () {
		const revenueCat = yield* getRevenueCatConfig(env);
		const usdPerCoin = yield* parsePositiveNumber(env.USD_PER_COIN, "USD_PER_COIN");
		return {
			...revenueCat,
			usdPerCoin,
		};
	});
}
