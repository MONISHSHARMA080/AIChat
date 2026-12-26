import type { ProviderMetadata } from "ai";
import { Context, Duration, Effect, flow, Layer, Option, Schema } from "effect";
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";
import {
	CloudflareEnv,
	parsePositiveNumberEnv,
	REQUEST_TIMEOUT_MS,
	requireEnv,
} from "../platform/env.ts";
import {
	errorMessage,
	type InternalError,
	ResourceExhaustedError,
	UnavailableError,
} from "../platform/errors.ts";

const REVENUECAT_BASE_URL = "https://api.revenuecat.com/v2";
const REQUEST_TIMEOUT = Duration.millis(REQUEST_TIMEOUT_MS);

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

const decodeCoinBalancesResponse = HttpClientResponse.schemaBodyJson(coinBalancesSchema);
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

function readErrorText(response: HttpClientResponse.HttpClientResponse): Effect.Effect<string> {
	return response.text.pipe(
		Effect.timeout(REQUEST_TIMEOUT),
		Effect.map((text) => text.slice(0, 500)),
		Effect.orElseSucceed(() => ""),
	);
}

function makeAuthorizedClient(baseClient: HttpClient.HttpClient, config: RevenueCatConfig) {
	return baseClient.pipe(
		HttpClient.mapRequest(
			flow(
				HttpClientRequest.prependUrl(REVENUECAT_BASE_URL),
				HttpClientRequest.bearerToken(config.secretApiKey),
				HttpClientRequest.acceptJson,
			),
		),
		HttpClient.timeout(REQUEST_TIMEOUT),
	);
}

function postCoinTransaction(
	baseClient: HttpClient.HttpClient,
	config: BillingConfig,
	uid: string,
	coinsToCharge: number,
	idempotencyKey: string,
): Effect.Effect<HttpClientResponse.HttpClientResponse, UnavailableError> {
	const path = `/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies/transactions`;
	const client = makeAuthorizedClient(baseClient, config);
	return HttpClientRequest.post(path).pipe(
		HttpClientRequest.setHeader("Idempotency-Key", idempotencyKey),
		HttpClientRequest.bodyJsonUnsafe({
			adjustments: { [config.coinCode]: -coinsToCharge },
		}),
		client.execute,
		Effect.tapError((error) =>
			Effect.logError("revenuecat_request_failed").pipe(
				Effect.annotateLogs({ path, error: errorMessage(error) }),
			),
		),
		Effect.mapError(() => new UnavailableError({ message: "billing deduction failed" })),
	);
}

function makeGetUserUsage(env: Env, baseClient: HttpClient.HttpClient) {
	return Effect.fn("Billing.getUserUsage")(function* (uid: string) {
		const config = yield* getRevenueCatConfig().pipe(Effect.provideService(CloudflareEnv, env));
		const path = `/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies`;
		const client = makeAuthorizedClient(baseClient, config);
		const response = yield* client
			.get(path, { urlParams: { include_empty_balances: "true" } })
			.pipe(
				Effect.tapError((error) =>
					Effect.logError("revenuecat_request_failed").pipe(
						Effect.annotateLogs({ path, error: errorMessage(error) }),
					),
				),
				Effect.mapError(
					() => new UnavailableError({ message: "balance is temporarily unavailable" }),
				),
			);

		return yield* HttpClientResponse.matchStatus(response, {
			404: () => Effect.succeed({ synced: false, balance: 0, balances: [] } satisfies Usage),
			"2xx": (okResponse) =>
				decodeCoinBalancesResponse(okResponse).pipe(
					Effect.timeout(REQUEST_TIMEOUT),
					Effect.tapError((error) =>
						Effect.logError("revenuecat_balance_invalid_payload").pipe(
							Effect.annotateLogs({ uid, error: errorMessage(error) }),
						),
					),
					Effect.mapError(
						() => new UnavailableError({ message: "balance is temporarily unavailable" }),
					),
					Effect.map((parsed) => {
						const balances = parsed.items.map((item) => ({
							code: item.currency_code,
							name: item.name ?? item.currency_code,
							balance: Math.max(0, Math.floor(item.balance)),
						}));
						const balance = balances.find((entry) => entry.code === config.coinCode)?.balance ?? 0;
						return { synced: true, balance, balances } satisfies Usage;
					}),
				),
			orElse: (failedResponse) =>
				readErrorText(failedResponse).pipe(
					Effect.tap((errorText) =>
						Effect.logError("revenuecat_balance_lookup_failed").pipe(
							Effect.annotateLogs({ uid, status: failedResponse.status, error: errorText }),
						),
					),
					Effect.andThen(
						Effect.fail(new UnavailableError({ message: "balance is temporarily unavailable" })),
					),
				),
		});
	});
}

function makeDrainRemainingCoins(
	baseClient: HttpClient.HttpClient,
	getUserUsage: (uid: string) => Effect.Effect<Usage, InternalError | UnavailableError>,
) {
	return Effect.fnUntraced(
		function* (config: BillingConfig, uid: string, requestedCoins: number, idempotencyKey: string) {
			const usage = yield* getUserUsage(uid);
			const chargedCoins = Math.min(requestedCoins, usage.balance);
			if (chargedCoins > 0) {
				const fallbackResponse = yield* postCoinTransaction(
					baseClient,
					config,
					uid,
					chargedCoins,
					`${idempotencyKey}:fallback`,
				);
				if (fallbackResponse.status < 200 || fallbackResponse.status >= 300) {
					const errorText = yield* readErrorText(fallbackResponse);
					yield* Effect.logError("revenuecat_fallback_deduction_failed").pipe(
						Effect.annotateLogs({
							uid,
							idempotencyKey,
							status: fallbackResponse.status,
							error: errorText,
						}),
					);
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
}

function makeDeductCoins(
	env: Env,
	baseClient: HttpClient.HttpClient,
	drainRemainingCoins: ReturnType<typeof makeDrainRemainingCoins>,
) {
	return Effect.fn("Billing.deductCoins")(function* (
		uid: string,
		gatewayCostUsd: number,
		idempotencyKey: string,
	) {
		if (gatewayCostUsd <= 0) {
			return { chargedCoins: 0, remainingBalance: null } satisfies CoinDeductionResult;
		}

		const config = yield* getBillingConfig().pipe(Effect.provideService(CloudflareEnv, env));
		const coinsToCharge = Math.max(
			1,
			Math.ceil(Number((gatewayCostUsd / config.usdPerCoin).toFixed(7))),
		);
		const response = yield* postCoinTransaction(
			baseClient,
			config,
			uid,
			coinsToCharge,
			idempotencyKey,
		);

		return yield* HttpClientResponse.matchStatus(response, {
			422: () =>
				drainRemainingCoins(config, uid, coinsToCharge, idempotencyKey).pipe(
					Effect.andThen(
						Effect.fail(new ResourceExhaustedError({ message: "insufficient credits" })),
					),
				),
			"2xx": (okResponse) =>
				decodeCoinBalancesResponse(okResponse).pipe(
					Effect.timeout(REQUEST_TIMEOUT),
					Effect.tapError((error) =>
						Effect.logWarning("revenuecat_deduction_invalid_payload").pipe(
							Effect.annotateLogs({ uid, idempotencyKey, error: errorMessage(error) }),
						),
					),
					Effect.option,
					Effect.map((parsed) => {
						const updatedEntry = Option.isSome(parsed)
							? parsed.value.items.find((entry) => entry.currency_code === config.coinCode)
							: undefined;
						const remainingBalance =
							updatedEntry !== undefined ? Math.max(0, Math.floor(updatedEntry.balance)) : null;
						return { chargedCoins: coinsToCharge, remainingBalance } satisfies CoinDeductionResult;
					}),
				),
			orElse: (failedResponse) =>
				readErrorText(failedResponse).pipe(
					Effect.tap((errorText) =>
						Effect.logError("revenuecat_deduction_failed").pipe(
							Effect.annotateLogs({
								uid,
								idempotencyKey,
								status: failedResponse.status,
								error: errorText,
							}),
						),
					),
					Effect.andThen(
						Effect.fail(new UnavailableError({ message: "billing deduction failed" })),
					),
				),
		});
	});
}

export class Billing extends Context.Service<
	Billing,
	{
		readonly getUserUsage: (uid: string) => Effect.Effect<Usage, InternalError | UnavailableError>;
		readonly deductCoins: (
			uid: string,
			gatewayCostUsd: number,
			idempotencyKey: string,
		) => Effect.Effect<
			CoinDeductionResult,
			InternalError | ResourceExhaustedError | UnavailableError
		>;
	}
>()("aichat/billing/Billing") {
	static readonly layer = Layer.effect(
		Billing,
		Effect.gen(function* () {
			const env = yield* CloudflareEnv;
			const httpClient = yield* HttpClient.HttpClient;
			const getUserUsage = makeGetUserUsage(env, httpClient);
			const drainRemainingCoins = makeDrainRemainingCoins(httpClient, getUserUsage);
			const deductCoins = makeDeductCoins(env, httpClient, drainRemainingCoins);
			return Billing.of({ getUserUsage, deductCoins });
		}),
	);
}

export function extractStepCostUsd(step: { providerMetadata?: ProviderMetadata }): number {
	const parsedMetadata = decodeStepMetadataOption(step.providerMetadata);
	if (Option.isNone(parsedMetadata)) {
		return 0;
	}
	const cost = parsedMetadata.value.gateway?.cost;
	return cost !== undefined && cost > 0 ? cost : 0;
}
