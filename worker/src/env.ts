import { Context, Effect } from "effect";
import { InternalError } from "./errors.ts";
import { logEvent } from "./logger.ts";

export const REQUEST_TIMEOUT_MS = 15_000;

export const CloudflareEnv = Context.Reference<Env>("aichat/CloudflareEnv", {
	defaultValue: () => {
		throw new Error("CloudflareEnv is not provided");
	},
});

export class WorkerExecutionContext extends Context.Service<
	WorkerExecutionContext,
	Pick<ExecutionContext, "waitUntil">
>()("aichat/WorkerExecutionContext") {}

export interface RevenueCatConfig {
	projectId: string;
	coinCode: string;
	secretApiKey: string;
}

export interface BillingConfig extends RevenueCatConfig {
	usdPerCoin: number;
}

export function requireEnv(
	value: string | undefined,
	name: string,
): Effect.Effect<string, InternalError> {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		logEvent("error", "invalid_environment", { missing: name });
		return Effect.fail(new InternalError({ message: "server misconfigured" }));
	}
	return Effect.succeed(trimmed);
}

function parsePositiveNumber(
	value: string | undefined,
	name: string,
	fallback?: number,
): Effect.Effect<number, InternalError> {
	const raw = value?.trim() ?? "";
	if (!raw && fallback !== undefined) {
		return Effect.succeed(fallback);
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		logEvent("error", "invalid_environment", { invalid: name });
		return Effect.fail(new InternalError({ message: "server misconfigured" }));
	}
	return Effect.succeed(parsed);
}

export function getModelCatalogConfig(
	env: Env,
): Effect.Effect<{ cacheTtlHours: number; logoBaseUrl: string }, InternalError> {
	return parsePositiveNumber(env.MODEL_CACHE_TTL_HOURS, "MODEL_CACHE_TTL_HOURS", 6).pipe(
		Effect.map((cacheTtlHours) => ({
			cacheTtlHours,
			logoBaseUrl: env.LOGO_BASE_URL ?? "",
		})),
	);
}

export function getRevenueCatConfig(env: Env): Effect.Effect<RevenueCatConfig, InternalError> {
	return Effect.gen(function* () {
		const projectId = yield* requireEnv(env.REVENUECAT_PROJECT_ID, "REVENUECAT_PROJECT_ID");
		const secretApiKey = yield* requireEnv(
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

export function getBillingConfig(env: Env): Effect.Effect<BillingConfig, InternalError> {
	return Effect.gen(function* () {
		const revenueCat = yield* getRevenueCatConfig(env);
		const usdPerCoin = yield* parsePositiveNumber(env.USD_PER_COIN, "USD_PER_COIN");
		return { ...revenueCat, usdPerCoin };
	});
}
