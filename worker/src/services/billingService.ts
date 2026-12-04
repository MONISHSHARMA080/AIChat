import { Context, Effect, Layer, Option, Schema } from "effect";
import {
	getBillingConfig,
	getRevenueCatConfig,
	REQUEST_TIMEOUT_MS,
	type RevenueCatConfig,
	WorkerEnv,
} from "../env.ts";
import {
	type ConfigError,
	DependencyUnavailableError,
	InsufficientCreditsError,
} from "../errors.ts";

const REVENUECAT_BASE_URL = "https://api.revenuecat.com/v2";

const CoinBalancesSchema = Schema.Struct({
	items: Schema.Array(
		Schema.Struct({
			currency_code: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
			name: Schema.optionalKey(Schema.NullishOr(Schema.String)),
			balance: Schema.Number,
		}),
	),
});

const StepMetadataSchema = Schema.Struct({
	gateway: Schema.optionalKey(
		Schema.Struct({
			cost: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
		}),
	),
});

export interface Usage {
	readonly synced: boolean;
	readonly balance: number;
	readonly balances: readonly {
		readonly code: string;
		readonly name: string;
		readonly balance: number;
	}[];
}

function readErrorText(response: Response): Effect.Effect<string> {
	return Effect.tryPromise({
		try: async () => (await response.text()).slice(0, 500),
		catch: () => "",
	}).pipe(Effect.orElseSucceed(() => ""));
}

function cancelBody(response: Response): Effect.Effect<void> {
	return Effect.tryPromise({
		try: () => response.body?.cancel() ?? Promise.resolve(),
		catch: () => undefined,
	}).pipe(Effect.ignore);
}

function requestRevenueCat(
	config: RevenueCatConfig,
	path: string,
	init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {},
): Effect.Effect<Response, DependencyUnavailableError> {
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
		catch: (cause) =>
			new DependencyUnavailableError({
				message: "balance is temporarily unavailable",
				cause,
			}),
	});
}

function postCoinDeduction(
	config: RevenueCatConfig,
	uid: string,
	coins: number,
	idempotencyKey: string,
): Effect.Effect<Response, DependencyUnavailableError> {
	return requestRevenueCat(
		config,
		`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies/transactions`,
		{
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				"Idempotency-Key": idempotencyKey,
			},
			body: JSON.stringify({
				adjustments: { [config.coinCode]: -coins },
			}),
		},
	);
}

function fetchUserUsage(
	config: RevenueCatConfig,
	uid: string,
): Effect.Effect<Usage, DependencyUnavailableError> {
	return Effect.gen(function* () {
		const response = yield* requestRevenueCat(
			config,
			`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies?include_empty_balances=true`,
		);
		if (response.status === 404) {
			yield* cancelBody(response);
			return { synced: false, balance: 0, balances: [] };
		}
		if (!response.ok) {
			const errorText = yield* readErrorText(response);
			yield* Effect.logError("revenuecat_balance_failed", {
				status: response.status,
				error: errorText,
			});
			return yield* new DependencyUnavailableError({
				message: "balance is temporarily unavailable",
			});
		}

		const json = yield* Effect.tryPromise({
			try: () => response.json(),
			catch: (cause) =>
				new DependencyUnavailableError({
					message: "balance is temporarily unavailable",
					cause,
				}),
		});
		const parsed = yield* Schema.decodeUnknownEffect(CoinBalancesSchema)(json).pipe(
			Effect.mapError(
				(cause) =>
					new DependencyUnavailableError({
						message: "balance is temporarily unavailable",
						cause,
					}),
			),
		);

		const balances = parsed.items.map((item) => ({
			code: item.currency_code,
			name: item.name ?? item.currency_code,
			balance: Math.max(0, Math.floor(item.balance)),
		}));
		const balance = balances.find((entry) => entry.code === config.coinCode)?.balance ?? 0;
		return { synced: true, balance, balances };
	});
}

function deductUserCoins(
	env: Env,
	uid: string,
	gatewayCostUsd: number,
	idempotencyKey: string,
): Effect.Effect<void, DependencyUnavailableError | ConfigError> {
	return Effect.gen(function* () {
		if (gatewayCostUsd <= 0) {
			return;
		}
		const config = yield* getBillingConfig(env);
		const coinsToCharge = Math.max(
			1,
			Math.ceil(Number((gatewayCostUsd / config.usdPerCoin).toFixed(7))),
		);

		const response = yield* postCoinDeduction(config, uid, coinsToCharge, idempotencyKey);
		if (response.status === 422) {
			yield* cancelBody(response);
			const currentBalance = (yield* fetchUserUsage(config, uid)).balance;
			const chargedCoins = Math.min(coinsToCharge, currentBalance);

			if (chargedCoins > 0) {
				const fallbackResponse = yield* postCoinDeduction(
					config,
					uid,
					chargedCoins,
					`${idempotencyKey}:fallback`,
				);
				if (!fallbackResponse.ok) {
					const errorText = yield* readErrorText(fallbackResponse);
					return yield* new DependencyUnavailableError({
						message: `fallback deduction ${fallbackResponse.status}: ${errorText}`,
					});
				}
				yield* cancelBody(fallbackResponse);
			}

			yield* Effect.logWarning("billing_shortfall", {
				uid,
				requestedCoins: coinsToCharge,
				chargedCoins,
				shortfallCoins: coinsToCharge - chargedCoins,
				balance: Math.max(0, currentBalance - chargedCoins),
				gatewayCostUsd,
			});
			return;
		}

		if (!response.ok) {
			const errorText = yield* readErrorText(response);
			return yield* new DependencyUnavailableError({
				message: `deduction ${response.status}: ${errorText}`,
			});
		}
		yield* cancelBody(response);
	});
}

export class BillingService extends Context.Service<
	BillingService,
	{
		readonly getUserUsage: (
			uid: string,
		) => Effect.Effect<Usage, DependencyUnavailableError | ConfigError>;
		readonly requireActiveCoins: (
			uid: string,
		) => Effect.Effect<number, InsufficientCreditsError | DependencyUnavailableError | ConfigError>;
		readonly deductCoins: (
			uid: string,
			gatewayCostUsd: number,
			idempotencyKey: string,
		) => Effect.Effect<void, DependencyUnavailableError | ConfigError>;
	}
>()("BillingService") {
	static readonly layer = Layer.effect(
		BillingService,
		Effect.gen(function* () {
			const env = yield* WorkerEnv;

			const getUserUsage = Effect.fn("BillingService.getUserUsage")(function* (uid: string) {
				const config = yield* getRevenueCatConfig(env);
				return yield* fetchUserUsage(config, uid);
			});

			const requireActiveCoins = Effect.fn("BillingService.requireActiveCoins")(function* (
				uid: string,
			) {
				const { balance } = yield* getUserUsage(uid);
				if (balance <= 0) {
					return yield* new InsufficientCreditsError({ message: "insufficient credits" });
				}
				return balance;
			});

			return {
				getUserUsage,
				requireActiveCoins,
				deductCoins: (uid, gatewayCostUsd, idempotencyKey) =>
					deductUserCoins(env, uid, gatewayCostUsd, idempotencyKey),
			};
		}),
	);
}

export function extractStepCostUsd(step: { providerMetadata?: unknown }): number {
	const parsedMetadata = Schema.decodeUnknownOption(StepMetadataSchema)(step.providerMetadata);
	if (Option.isNone(parsedMetadata)) {
		return 0;
	}
	const rawCost = parsedMetadata.value.gateway?.cost;
	const parsed = typeof rawCost === "number" ? rawCost : Number(rawCost);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}
