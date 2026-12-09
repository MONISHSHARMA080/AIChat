import { z } from "zod";
import { REQUEST_TIMEOUT_MS } from "../env.ts";
import { logEvent } from "../logger.ts";
import type { ModelPricing } from "../types/chat.ts";

const VERCEL_AI_GATEWAY_MODELS_URL = "https://ai-gateway.vercel.sh/v1/models";
const MODEL_CATALOG_CACHE_URL = "https://cache.aichat.internal/ai-models/catalog-v2";

const gatewayModelsSchema = z.object({
	data: z.array(
		z.object({
			id: z.string().min(1),
			name: z.string().min(1),
			description: z.string().nullish(),
			type: z.string().nullish(),
			pricing: z
				.object({
					input: z.union([z.string(), z.number()]).nullish(),
					output: z.union([z.string(), z.number()]).nullish(),
				})
				.nullish(),
			reasoning_options: z
				.array(
					z.object({
						type: z.string(),
						values: z.array(z.string()).nullish(),
					}),
				)
				.nullish(),
		}),
	),
});

export interface ModelInfo {
	id: string;
	name: string;
	description: string | null;
	pricing: ModelPricing | null;
	reasoning: string[];
	provider: string;
	logoUrl: string | null;
}

const cachedModelsSchema = z.array(
	z.object({
		id: z.string(),
		name: z.string(),
		description: z.string().nullable(),
		pricing: z.object({ input: z.number(), output: z.number() }).nullable(),
		reasoning: z.array(z.string()),
		provider: z.string(),
		logoUrl: z.string().nullable(),
	}),
);

function parsePrice(value: string | number | null | undefined): number | null {
	if (value === null || value === undefined || value === "") {
		return null;
	}
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function buildLogoUrl(normalizedLogoBase: string, provider: string): string | null {
	if (!normalizedLogoBase) {
		return null;
	}
	try {
		return new URL(`logos/${provider.toLowerCase()}.svg`, normalizedLogoBase).toString();
	} catch (error) {
		logEvent("warn", "invalid_logo_base_url", {
			logoBaseUrl: normalizedLogoBase,
			error: error instanceof Error ? error.message : String(error),
		});
		return null;
	}
}

export async function fetchAvailableModels(options: {
	logoBaseUrl: string;
	cacheTtlHours: number;
	ctx: Pick<ExecutionContext, "waitUntil">;
}): Promise<ModelInfo[]> {
	const cacheTtlSeconds = Math.max(1, Math.floor(options.cacheTtlHours * 3600));
	const trimmedLogoBase = options.logoBaseUrl.trim();
	const normalizedLogoBase = trimmedLogoBase
		? trimmedLogoBase.endsWith("/")
			? trimmedLogoBase
			: `${trimmedLogoBase}/`
		: "";
	const cacheKeyRequest = new Request(
		`${MODEL_CATALOG_CACHE_URL}?logoBase=${encodeURIComponent(normalizedLogoBase)}`,
		{ method: "GET" },
	);

	try {
		const cachedResponse = await caches.default.match(cacheKeyRequest);
		if (cachedResponse) {
			const parsedCache = cachedModelsSchema.safeParse(await cachedResponse.json());
			if (parsedCache.success) {
				return parsedCache.data;
			}
		}
	} catch (error) {
		logEvent("warn", "model_catalog_cache_read_failed", {
			error: error instanceof Error ? error.message : String(error),
		});
	}

	const response = await fetch(VERCEL_AI_GATEWAY_MODELS_URL, {
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`catalog request failed: ${response.status}`);
	}

	const parsedCatalog = gatewayModelsSchema.parse(await response.json());
	const models: ModelInfo[] = parsedCatalog.data
		.filter((entry) => (entry.type ?? "language") === "language")
		.map((entry) => {
			const input = parsePrice(entry.pricing?.input);
			const output = parsePrice(entry.pricing?.output);
			const provider = entry.id.split("/")[0] || "other";
			const reasoningLevels = (entry.reasoning_options ?? [])
				.filter((option) => option.type === "effort")
				.flatMap((option) => option.values ?? []);
			return {
				id: entry.id,
				name: entry.name,
				description: entry.description ?? null,
				pricing: input !== null && output !== null ? { input, output } : null,
				reasoning: [...new Set(reasoningLevels)],
				provider,
				logoUrl: buildLogoUrl(normalizedLogoBase, provider),
			};
		});

	options.ctx.waitUntil(
		caches.default
			.put(
				cacheKeyRequest,
				new Response(JSON.stringify(models), {
					headers: {
						"Content-Type": "application/json",
						"Cache-Control": `public, max-age=${cacheTtlSeconds}`,
					},
				}),
			)
			.catch((error) => {
				logEvent("warn", "model_catalog_cache_write_failed", {
					error: error instanceof Error ? error.message : String(error),
				});
			}),
	);

	return models;
}
