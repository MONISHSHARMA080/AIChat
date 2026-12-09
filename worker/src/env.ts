import { AppError } from "./errors.ts";
import { logEvent } from "./logger.ts";

export const REQUEST_TIMEOUT_MS = 15_000;

const PLACEHOLDER_REVENUECAT_PROJECT_ID = "proj_replace_me";

export interface RevenueCatConfig {
	projectId: string;
	coinCode: string;
	secretApiKey: string;
}

export interface BillingConfig extends RevenueCatConfig {
	usdPerCoin: number;
}

export function requireEnv(value: string | undefined, name: string): string {
	const trimmed = value?.trim() ?? "";
	if (!trimmed) {
		logEvent("error", "invalid_environment", { missing: name });
		throw new AppError("internal", "server misconfigured");
	}
	return trimmed;
}

function parsePositiveNumber(value: string | undefined, name: string, fallback?: number): number {
	const raw = value?.trim() ?? "";
	if (!raw && fallback !== undefined) {
		return fallback;
	}
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		logEvent("error", "invalid_environment", { invalid: name });
		throw new AppError("internal", "server misconfigured");
	}
	return parsed;
}

export function getModelCatalogConfig(env: Env): { cacheTtlHours: number; logoBaseUrl: string } {
	return {
		cacheTtlHours: parsePositiveNumber(env.MODEL_CACHE_TTL_HOURS, "MODEL_CACHE_TTL_HOURS", 6),
		logoBaseUrl: env.LOGO_BASE_URL ?? "",
	};
}

export function getRevenueCatConfig(env: Env): RevenueCatConfig {
	const projectId = requireEnv(env.REVENUECAT_PROJECT_ID, "REVENUECAT_PROJECT_ID");
	if (projectId === PLACEHOLDER_REVENUECAT_PROJECT_ID) {
		logEvent("error", "invalid_environment", { invalid: "REVENUECAT_PROJECT_ID" });
		throw new AppError("internal", "server misconfigured");
	}
	return {
		projectId,
		coinCode: env.REVENUECAT_COIN_CODE?.trim() || "COIN",
		secretApiKey: requireEnv(env.REVENUECAT_SECRET_API_KEY, "REVENUECAT_SECRET_API_KEY"),
	};
}

export function getBillingConfig(env: Env): BillingConfig {
	return {
		...getRevenueCatConfig(env),
		usdPerCoin: parsePositiveNumber(env.USD_PER_COIN, "USD_PER_COIN"),
	};
}
