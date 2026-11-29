import { z } from "zod";
import { parsePositiveNumber, REQUEST_TIMEOUT_MS, requireEnv } from "../http.ts";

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

export interface BillingConfig {
	projectId: string;
	coinCode: string;
	secretApiKey: string;
	usdPerCoin: number;
}

export function getRevenueCatConfig(env: Env): Omit<BillingConfig, "usdPerCoin"> {
	return {
		projectId: requireEnv(env.REVENUECAT_PROJECT_ID, "REVENUECAT_PROJECT_ID"),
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

function rcFetch(
	config: Omit<BillingConfig, "usdPerCoin">,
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

export async function getUserUsage(config: Omit<BillingConfig, "usdPerCoin">, uid: string) {
	const response = await rcFetch(
		config,
		`/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies?include_empty_balances=true`,
	);
	if (response.status === 404) {
		await response.body?.cancel();
		return {
			synced: false,
			balance: 0,
			balances: [] as { code: string; name: string; balance: number }[],
		};
	}
	if (!response.ok) {
		throw new Error(
			`revenueCat balance lookup ${response.status}: ${(await response.text()).slice(0, 500)}`,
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
	const path = `/projects/${encodeURIComponent(config.projectId)}/customers/${encodeURIComponent(uid)}/virtual_currencies/transactions`;
	const charge = (coins: number, key: string) =>
		rcFetch(config, path, {
			method: "POST",
			headers: { "Content-Type": "application/json", "Idempotency-Key": key },
			body: JSON.stringify({ adjustments: { [config.coinCode]: -coins } }),
		});

	const response = await charge(coinsToCharge, idempotencyKey);
	if (response.status === 422) {
		await response.body?.cancel();
		const currentBalance = (await getUserUsage(config, uid)).balance;
		const chargedCoins = Math.min(coinsToCharge, currentBalance);

		if (chargedCoins > 0) {
			const fallback = await charge(chargedCoins, `${idempotencyKey}:fallback`);
			if (!fallback.ok) {
				throw new Error(
					`fallback deduction ${fallback.status}: ${(await fallback.text()).slice(0, 500)}`,
				);
			}
			await fallback.body?.cancel();
		}

		console.warn({
			event: "billing_shortfall",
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
		throw new Error(`deduction ${response.status}: ${(await response.text()).slice(0, 500)}`);
	}
	await response.body?.cancel();
}

export function extractStepCostUsd(step: { providerMetadata?: unknown }): number {
	const rawCost = (step.providerMetadata as { gateway?: { cost?: unknown } } | undefined)?.gateway
		?.cost;
	const parsed = typeof rawCost === "number" ? rawCost : Number(rawCost);
	return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}
