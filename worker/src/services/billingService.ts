import type { ProviderMetadata } from "ai";
import { Effect } from "effect";
import { z } from "zod";
import {
	getBillingConfig,
	getRevenueCatConfig,
	REQUEST_TIMEOUT_MS,
	type BillingConfig,
	type RevenueCatConfig,
} from "../env.ts";
import { ResourceExhaustedError, UnavailableError } from "../errors.ts";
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

function readErrorText(response: Response): Effect.Effect<string> {
	return Effect.promise(() =>
		response.text().then(
			(text) => text.slice(0, 500),
			() => "",
		),
	);
}

function cancelResponseBody(response: Response): Effect.Effect<void> {
	return Effect.promise(() =>
		response.body ? response.body.cancel().catch(() => undefined) : Promise.resolve(),
	);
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

function postCoinTransaction(
	config: BillingConfig,
	uid: string,
	coinsToCharge: number,
	idempotencyKey: string,
): Effect.Effect<Response, UnavailableError> {
	return requestRevenueCat(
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
}

export const getUserUsage = Effect.fn("getUserUsage")(function* (uid: string) {
	const config = yield* getRevenueCatConfig();
	const response = yield* requestRevenueCat(
		config,
		`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies?include_empty_balances=true`,
		"balance is temporarily unavailable",
	);
	if (response.status === 404) {
		yield* cancelResponseBody(response);
		return { synced: false, balance: 0, balances: [] } satisfies Usage;
	}
	if (!response.ok) {
		const errorText = yield* readErrorText(response);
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
	return { synced: true, balance, balances } satisfies Usage;
});

function drainRemainingCoins(
	config: BillingConfig,
	uid: string,
	requestedCoins: number,
	idempotencyKey: string,
) {
	return Effect.gen(function* () {
		const usage = yield* getUserUsage(uid);
		const chargedCoins = Math.min(requestedCoins, usage.balance);
		if (chargedCoins > 0) {
			const fallbackResponse = yield* postCoinTransaction(
				config,
				uid,
				chargedCoins,
				`${idempotencyKey}:fallback`,
			);
			if (!fallbackResponse.ok) {
				const errorText = yield* readErrorText(fallbackResponse);
				logEvent("error", "revenuecat_fallback_deduction_failed", {
					uid,
					idempotencyKey,
					status: fallbackResponse.status,
					error: errorText,
				});
			} else {
				yield* cancelResponseBody(fallbackResponse);
			}
		}
		logEvent("warn", "billing_shortfall", {
			uid,
			idempotencyKey,
			requestedCoins,
			chargedCoins,
			availableBalance: usage.balance,
		});
	}).pipe(
		Effect.catch((error) => {
			logEvent("error", "revenuecat_fallback_deduction_failed", {
				uid,
				idempotencyKey,
				error: error.message,
			});
			return Effect.void;
		}),
	);
}

export const deductCoins = Effect.fn("deductCoins")(function* (
	uid: string,
	gatewayCostUsd: number,
	idempotencyKey: string,
) {
	if (gatewayCostUsd <= 0) {
		return { chargedCoins: 0, remainingBalance: null } satisfies CoinDeductionResult;
	}

	const config = yield* getBillingConfig();
	const coinsToCharge = Math.max(
		1,
		Math.ceil(Number((gatewayCostUsd / config.usdPerCoin).toFixed(7))),
	);
	const response = yield* postCoinTransaction(config, uid, coinsToCharge, idempotencyKey);

	if (response.status === 422) {
		yield* cancelResponseBody(response);
		yield* drainRemainingCoins(config, uid, coinsToCharge, idempotencyKey);
		return yield* new ResourceExhaustedError({ message: "insufficient credits" });
	}

	if (!response.ok) {
		const errorText = yield* readErrorText(response);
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

	return { chargedCoins: coinsToCharge, remainingBalance } satisfies CoinDeductionResult;
});

export function extractStepCostUsd(step: { providerMetadata?: ProviderMetadata }): number {
	const parsedMetadata = stepMetadataSchema.safeParse(step.providerMetadata);
	if (!parsedMetadata.success) {
		return 0;
	}
	const rawCost = parsedMetadata.data.gateway?.cost;
	const parsed = typeof rawCost === "number" ? rawCost : Number(rawCost);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}
