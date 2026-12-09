import type { ProviderMetadata } from "ai";
import { Effect, Option, Schema } from "effect";
import {
	CloudflareEnv,
	parsePositiveNumberEnv,
	REQUEST_TIMEOUT_MS,
	requireEnv,
} from "../platform/env.ts";
import {
	errorMessage,
	InternalError,
	ResourceExhaustedError,
	UnavailableError,
} from "../platform/errors.ts";

const REVENUECAT_BASE_URL = "https://api.revenuecat.com/v2";

interface RevenueCatConfig {
	projectId: string;
	coinCode: string;
	secretApiKey: string;
}

interface BillingConfig extends RevenueCatConfig {
	usdPerCoin: number;
}

const coinBalancesSchema = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			currency_code: Schema.NonEmptyString,
			name: Schema.optional(Schema.NullOr(Schema.String)),
			balance: Schema.Finite,
		}),
	),
});

const stepMetadataSchema = Schema.Struct({
	gateway: Schema.optional(
		Schema.Struct({
			cost: Schema.optional(Schema.Union([Schema.Finite, Schema.FiniteFromString])),
		}),
	),
});

const decodeCoinBalances = Schema.decodeUnknownEffect(coinBalancesSchema);
const decodeStepMetadataOption = Schema.decodeUnknownOption(stepMetadataSchema);

export interface Usage {
	synced: boolean;
	balance: number;
	balances: { code: string; name: string; balance: number }[];
}

export interface CoinDeductionResult {
	chargedCoins: number;
	remainingBalance: number | null;
}

const getRevenueCatConfig = Effect.fnUntraced(function* (): Effect.fn.Return<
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

const getBillingConfig = Effect.fnUntraced(function* (): Effect.fn.Return<
	BillingConfig,
	InternalError,
	CloudflareEnv
> {
	const revenueCat = yield* getRevenueCatConfig();
	const usdPerCoin = yield* parsePositiveNumberEnv("USD_PER_COIN");
	return { ...revenueCat, usdPerCoin };
});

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

const requestRevenueCat = Effect.fnUntraced(function* (
	config: RevenueCatConfig,
	path: string,
	unavailableMessage: string,
	init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {},
): Effect.fn.Return<Response, UnavailableError> {
	return yield* Effect.tryPromise({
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
		catch: errorMessage,
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("revenuecat_request_failed").pipe(Effect.annotateLogs({ path, error })),
		),
		Effect.mapError(() => new UnavailableError({ message: unavailableMessage })),
	);
});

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
		yield* Effect.logError("revenuecat_balance_lookup_failed").pipe(
			Effect.annotateLogs({ uid, status: response.status, error: errorText }),
		);
		return yield* new UnavailableError({ message: "balance is temporarily unavailable" });
	}

	const json = yield* Effect.tryPromise({
		try: (): Promise<unknown> => response.json(),
		catch: errorMessage,
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("revenuecat_balance_invalid_payload").pipe(
				Effect.annotateLogs({ uid, error }),
			),
		),
		Effect.mapError(() => new UnavailableError({ message: "balance is temporarily unavailable" })),
	);
	const parsed = yield* decodeCoinBalances(json).pipe(
		Effect.tapError((error) =>
			Effect.logError("revenuecat_balance_invalid_payload").pipe(
				Effect.annotateLogs({ uid, error: error.message }),
			),
		),
		Effect.mapError(() => new UnavailableError({ message: "balance is temporarily unavailable" })),
	);

	const balances = parsed.items.map((item) => ({
		code: item.currency_code,
		name: item.name ?? item.currency_code,
		balance: Math.max(0, Math.floor(item.balance)),
	}));
	const balance = balances.find((entry) => entry.code === config.coinCode)?.balance ?? 0;
	return { synced: true, balance, balances } satisfies Usage;
});

const drainRemainingCoins = Effect.fnUntraced(
	function* (config: BillingConfig, uid: string, requestedCoins: number, idempotencyKey: string) {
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
				yield* Effect.logError("revenuecat_fallback_deduction_failed").pipe(
					Effect.annotateLogs({
						uid,
						idempotencyKey,
						status: fallbackResponse.status,
						error: errorText,
					}),
				);
			} else {
				yield* cancelResponseBody(fallbackResponse);
			}
		}
		yield* Effect.logWarning("billing_shortfall").pipe(
			Effect.annotateLogs({
				uid,
				idempotencyKey,
				requestedCoins,
				chargedCoins,
				availableBalance: usage.balance,
			}),
		);
	},
	(effect, _config, uid, _requestedCoins, idempotencyKey) =>
		Effect.catch(effect, (error) =>
			Effect.logError("revenuecat_fallback_deduction_failed").pipe(
				Effect.annotateLogs({ uid, idempotencyKey, error: error.message }),
			),
		),
);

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
		yield* Effect.logError("revenuecat_deduction_failed").pipe(
			Effect.annotateLogs({
				uid,
				idempotencyKey,
				status: response.status,
				error: errorText,
			}),
		);
		return yield* new UnavailableError({ message: "billing deduction failed" });
	}

	const parsed = yield* Effect.tryPromise({
		try: (): Promise<unknown> => response.json(),
		catch: errorMessage,
	}).pipe(
		Effect.flatMap((body) =>
			decodeCoinBalances(body).pipe(Effect.mapError((error) => error.message)),
		),
		Effect.tapError((error) =>
			Effect.logWarning("revenuecat_deduction_invalid_payload").pipe(
				Effect.annotateLogs({ uid, idempotencyKey, error }),
			),
		),
		Effect.option,
	);
	const updatedEntry = Option.isSome(parsed)
		? parsed.value.items.find((entry) => entry.currency_code === config.coinCode)
		: undefined;
	const remainingBalance =
		updatedEntry !== undefined ? Math.max(0, Math.floor(updatedEntry.balance)) : null;

	return { chargedCoins: coinsToCharge, remainingBalance } satisfies CoinDeductionResult;
});

export function extractStepCostUsd(step: { providerMetadata?: ProviderMetadata }): number {
	const parsedMetadata = decodeStepMetadataOption(step.providerMetadata);
	if (Option.isNone(parsedMetadata)) {
		return 0;
	}
	const cost = parsedMetadata.value.gateway?.cost;
	return cost !== undefined && cost > 0 ? cost : 0;
}
