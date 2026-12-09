import { Context, Effect } from "effect";
import { InternalError } from "./errors.ts";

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

export const requireEnv = Effect.fnUntraced(function* (
	name: StringEnvKey,
): Effect.fn.Return<string, InternalError, CloudflareEnv> {
	const env = yield* CloudflareEnv;
	const value = env[name];
	const trimmed = typeof value === "string" ? value.trim() : "";
	if (!trimmed) {
		yield* Effect.logError("invalid_environment").pipe(Effect.annotateLogs({ missing: name }));
		return yield* new InternalError({ message: "server misconfigured" });
	}
	return trimmed;
});

const parsePositiveNumber = Effect.fnUntraced(function* (
	name: StringEnvKey,
	fallback?: number,
): Effect.fn.Return<number, InternalError, CloudflareEnv> {
	const env = yield* CloudflareEnv;
	const value = env[name];
	const raw = typeof value === "string" ? value.trim() : "";
	if (!raw && fallback !== undefined) {
		return fallback;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		yield* Effect.logError("invalid_environment").pipe(Effect.annotateLogs({ invalid: name }));
		return yield* new InternalError({ message: "server misconfigured" });
	}
	return parsed;
});

export const getModelCatalogConfig = Effect.fnUntraced(function* (): Effect.fn.Return<
	{ cacheTtlHours: number; logoBaseUrl: string },
	InternalError,
	CloudflareEnv
> {
	const env = yield* CloudflareEnv;
	const cacheTtlHours = yield* parsePositiveNumber("MODEL_CACHE_TTL_HOURS", 6);
	return {
		cacheTtlHours,
		logoBaseUrl: env.LOGO_BASE_URL ?? "",
	};
});

export const getRevenueCatConfig = Effect.fnUntraced(function* (): Effect.fn.Return<
	RevenueCatConfig,
	InternalError,
	CloudflareEnv
> {
	const env = yield* CloudflareEnv;
	const projectId = yield* requireEnv("REVENUECAT_PROJECT_ID");
	const secretApiKey = yield* requireEnv("REVENUECAT_SECRET_API_KEY");
	return {
		projectId,
		coinCode: env.REVENUECAT_COIN_CODE?.trim() || "COIN",
		secretApiKey,
	};
});

export const getBillingConfig = Effect.fnUntraced(function* (): Effect.fn.Return<
	BillingConfig,
	InternalError,
	CloudflareEnv
> {
	const revenueCat = yield* getRevenueCatConfig();
	const usdPerCoin = yield* parsePositiveNumber("USD_PER_COIN");
	return { ...revenueCat, usdPerCoin };
});
