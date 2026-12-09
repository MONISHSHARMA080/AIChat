import { Context, Effect, Layer } from "effect";
import { z } from "zod";
import {
	CloudflareEnv,
	getBillingConfig,
	getRevenueCatConfig,
	REQUEST_TIMEOUT_MS,
	type BillingConfig,
	type RevenueCatConfig,
} from "../env.ts";
import { InternalError, ResourceExhaustedError, UnavailableError } from "../errors.ts";
import { logEvent } from "../logger.ts";

const REVENUECAT_BASE_URL = "https://api.revenuecat.com/v2";

const coinBalancesSchema = z.object({
	items: z.array(
		z.object({
			currency_code: z.string().min(1),
			name: z.string().nullish(),
			balance: z.number(),
		}),
	),
});

const stepMetadataSchema = z.object({
	gateway: z
		.object({
			cost: z.union([z.number(), z.string()]).optional(),
		})
		.optional(),
});

export interface Usage {
	synced: boolean;
	balance: number;
	balances: { code: string; name: string; balance: number }[];
}

export interface CoinDeductionResult {
	chargedCoins: number;
	remainingBalance: number | null;
}

function requestRevenueCat(
	config: RevenueCatConfig,
	path: string,
	unavailableMessage: string,
	init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {},
): Effect.Effect<Response, UnavailableError> {
	return Effect.tryPromise({
		try: () =>
			fetch(`${REVENUECAT_BASE_URL}${path}`, {
				...init,
				headers: {
					Authorization: `Bearer ${config.secretApiKey}`,
					Accept: "application/json",
					...init.headers,
				},
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			}),
		catch: (error) => {
			logEvent("error", "revenuecat_request_failed", {
				path,
				error: error instanceof Error ? error.message : String(error),
			});
			return new UnavailableError({ message: unavailableMessage });
		},
	});
}

function fetchUsageWithConfig(
	config: RevenueCatConfig,
	uid: string,
): Effect.Effect<Usage, UnavailableError> {
	return Effect.gen(function* () {
		const response = yield* requestRevenueCat(
			config,
			`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies?include_empty_balances=true`,
			"balance is temporarily unavailable",
		);
		if (response.status === 404) {
			yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
			return { synced: false, balance: 0, balances: [] };
		}
		if (!response.ok) {
			const errorText = yield* Effect.promise(() =>
				response.text().then(
					(text) => text.slice(0, 500),
					() => "",
				),
			);
			logEvent("error", "revenuecat_balance_lookup_failed", {
				uid,
				status: response.status,
				error: errorText,
			});
			return yield* new UnavailableError({ message: "balance is temporarily unavailable" });
		}

		const json = yield* Effect.tryPromise({
			try: () => response.json(),
			catch: () => new UnavailableError({ message: "balance is temporarily unavailable" }),
		});
		const parsed = coinBalancesSchema.safeParse(json);
		if (!parsed.success) {
			logEvent("error", "revenuecat_balance_invalid_payload", { uid });
			return yield* new UnavailableError({ message: "balance is temporarily unavailable" });
		}

		const balances = parsed.data.items.map((item) => ({
			code: item.currency_code,
			name: item.name ?? item.currency_code,
			balance: Math.max(0, Math.floor(item.balance)),
		}));
		const balance = balances.find((entry) => entry.code === config.coinCode)?.balance ?? 0;
		return { synced: true, balance, balances };
	});
}

function deductCoinsWithConfig(
	config: BillingConfig,
	uid: string,
	gatewayCostUsd: number,
	idempotencyKey: string,
): Effect.Effect<CoinDeductionResult, ResourceExhaustedError | UnavailableError> {
	return Effect.gen(function* () {
		if (gatewayCostUsd <= 0) {
			return { chargedCoins: 0, remainingBalance: null };
		}

		const coinsToCharge = Math.max(
			1,
			Math.ceil(Number((gatewayCostUsd / config.usdPerCoin).toFixed(7))),
		);
		const response = yield* requestRevenueCat(
			config,
			`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies/transactions`,
			"billing deduction failed",
			{
				method: "POST",
				headers: {
					"Content-Type": "application/json",
					"Idempotency-Key": idempotencyKey,
				},
				body: JSON.stringify({
					adjustments: { [config.coinCode]: -coinsToCharge },
				}),
			},
		);

		if (response.status === 422) {
			yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
			return yield* new ResourceExhaustedError({ message: "insufficient credits" });
		}

		if (!response.ok) {
			const errorText = yield* Effect.promise(() =>
				response.text().then(
					(text) => text.slice(0, 500),
					() => "",
				),
			);
			logEvent("error", "revenuecat_deduction_failed", {
				uid,
				idempotencyKey,
				status: response.status,
				error: errorText,
			});
			return yield* new UnavailableError({ message: "billing deduction failed" });
		}

		const parsed = yield* Effect.promise(() =>
			response.json().then(
				(body) => coinBalancesSchema.safeParse(body),
				() => null,
			),
		);
		const updatedEntry = parsed?.success
			? parsed.data.items.find((entry) => entry.currency_code === config.coinCode)
			: undefined;
		const remainingBalance =
			updatedEntry !== undefined ? Math.max(0, Math.floor(updatedEntry.balance)) : null;

		return { chargedCoins: coinsToCharge, remainingBalance };
	});
}

export function extractStepCostUsd(step: { providerMetadata?: unknown }): number {
	const parsedMetadata = stepMetadataSchema.safeParse(step.providerMetadata);
	if (!parsedMetadata.success) {
		return 0;
	}
	const rawCost = parsedMetadata.data.gateway?.cost;
	const parsed = typeof rawCost === "number" ? rawCost : Number(rawCost);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export class BillingService extends Context.Service<
	BillingService,
	{
		readonly getUserUsage: (uid: string) => Effect.Effect<Usage, UnavailableError | InternalError>;
		readonly getUserCoinBalance: (
			uid: string,
		) => Effect.Effect<number, UnavailableError | InternalError>;
		readonly deductCoins: (
			uid: string,
			gatewayCostUsd: number,
			idempotencyKey: string,
		) => Effect.Effect<
			CoinDeductionResult,
			ResourceExhaustedError | UnavailableError | InternalError
		>;
	}
>()("aichat/BillingService") {}

export const BillingServiceLive = Layer.succeed(BillingService, {
	getUserUsage: Effect.fn("BillingService.getUserUsage")(function* (uid: string) {
		const env = yield* CloudflareEnv;
		const config = yield* getRevenueCatConfig(env);
		return yield* fetchUsageWithConfig(config, uid);
	}),

	getUserCoinBalance: Effect.fn("BillingService.getUserCoinBalance")(function* (uid: string) {
		const env = yield* CloudflareEnv;
		const config = yield* getRevenueCatConfig(env);
		const usage = yield* fetchUsageWithConfig(config, uid);
		return usage.balance;
	}),

	deductCoins: Effect.fn("BillingService.deductCoins")(function* (
		uid: string,
		gatewayCostUsd: number,
		idempotencyKey: string,
	) {
		const env = yield* CloudflareEnv;
		const config = yield* getBillingConfig(env);
		return yield* deductCoinsWithConfig(config, uid, gatewayCostUsd, idempotencyKey);
	}),
});
