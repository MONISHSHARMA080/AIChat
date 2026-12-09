import { z } from "zod";
import { REQUEST_TIMEOUT_MS, type BillingConfig, type RevenueCatConfig } from "../env.ts";
import { logEvent } from "../logger.ts";

const REVENUECAT_BASE_URL = "https://api.revenuecat.com/v2";
const MAX_FALLBACK_DEDUCTION_ATTEMPTS = 3;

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

interface Usage {
	synced: boolean;
	balance: number;
	balances: { code: string; name: string; balance: number }[];
}

async function readErrorText(response: Response): Promise<string> {
	return (await response.text()).slice(0, 500);
}

function requestRevenueCat(
	config: RevenueCatConfig,
	path: string,
	init: Omit<RequestInit, "headers"> & { headers?: Record<string, string> } = {},
): Promise<Response> {
	return fetch(`${REVENUECAT_BASE_URL}${path}`, {
		...init,
		headers: {
			Authorization: `Bearer ${config.secretApiKey}`,
			Accept: "application/json",
			...init.headers,
		},
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
}

function postCoinDeduction(
	config: BillingConfig,
	uid: string,
	coins: number,
	idempotencyKey: string,
): Promise<Response> {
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

export async function getUserUsage(config: RevenueCatConfig, uid: string): Promise<Usage> {
	const response = await requestRevenueCat(
		config,
		`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies?include_empty_balances=true`,
	);
	if (response.status === 404) {
		const errorText = await readErrorText(response);
		if (errorText.toLowerCase().includes("customer")) {
			return { synced: false, balance: 0, balances: [] };
		}
		logEvent("error", "revenuecat_not_found", {
			uid,
			error: errorText,
		});
		throw new Error(`revenueCat balance lookup 404: ${errorText}`);
	}
	if (!response.ok) {
		throw new Error(
			`revenueCat balance lookup ${response.status}: ${await readErrorText(response)}`,
		);
	}

	const parsed = coinBalancesSchema.safeParse(await response.json());
	if (!parsed.success) {
		throw new Error("revenueCat balance returned unexpected payload");
	}

	const balances = parsed.data.items.map((item) => ({
		code: item.currency_code,
		name: item.name ?? item.currency_code,
		balance: Math.max(0, Math.floor(item.balance)),
	}));
	const balance = balances.find((entry) => entry.code === config.coinCode)?.balance ?? 0;
	return { synced: true, balance, balances };
}

export async function getUserCoinBalance(config: RevenueCatConfig, uid: string): Promise<number> {
	return (await getUserUsage(config, uid)).balance;
}

export async function deductCoinsOrThrow(
	config: BillingConfig,
	uid: string,
	gatewayCostUsd: number,
	idempotencyKey: string,
): Promise<void> {
	if (gatewayCostUsd <= 0) {
		return;
	}

	const coinsToCharge = Math.max(
		1,
		Math.ceil(Number((gatewayCostUsd / config.usdPerCoin).toFixed(7))),
	);

	const response = await postCoinDeduction(config, uid, coinsToCharge, idempotencyKey);
	if (response.status === 422) {
		await response.body?.cancel();
		for (let attempt = 1; attempt <= MAX_FALLBACK_DEDUCTION_ATTEMPTS; attempt += 1) {
			const currentBalance = await getUserCoinBalance(config, uid);
			const chargedCoins = Math.min(coinsToCharge, currentBalance);

			if (chargedCoins > 0) {
				const fallbackResponse = await postCoinDeduction(
					config,
					uid,
					chargedCoins,
					`${idempotencyKey}:fallback:${chargedCoins}`,
				);
				if (fallbackResponse.status === 422 && attempt < MAX_FALLBACK_DEDUCTION_ATTEMPTS) {
					await fallbackResponse.body?.cancel();
					continue;
				}
				if (!fallbackResponse.ok) {
					throw new Error(
						`fallback deduction ${fallbackResponse.status}: ${await readErrorText(fallbackResponse)}`,
					);
				}
				await fallbackResponse.body?.cancel();
			}

			logEvent("warn", "billing_shortfall", {
				uid,
				requestedCoins: coinsToCharge,
				chargedCoins,
				shortfallCoins: coinsToCharge - chargedCoins,
				balance: Math.max(0, currentBalance - chargedCoins),
				gatewayCostUsd,
			});
			return;
		}
	}

	if (!response.ok) {
		throw new Error(`deduction ${response.status}: ${await readErrorText(response)}`);
	}
	await response.body?.cancel();
}

export function extractStepCostUsd(step: { providerMetadata?: unknown }): number {
	if (step.providerMetadata === undefined) {
		return 0;
	}
	const parsedMetadata = stepMetadataSchema.safeParse(step.providerMetadata);
	if (!parsedMetadata.success) {
		logEvent("warn", "missing_gateway_cost", { reason: "invalid_metadata" });
		return 0;
	}
	const rawCost = parsedMetadata.data.gateway?.cost;
	const parsed = typeof rawCost === "number" ? rawCost : Number(rawCost);
	if (!Number.isFinite(parsed) || parsed <= 0) {
		logEvent("warn", "missing_gateway_cost", { reason: "non_positive_or_missing" });
		return 0;
	}
	return parsed;
}
