import { Context, Effect, Layer } from "effect";
import { z } from "zod";
import {
	CloudflareEnv,
	getModelCatalogConfig,
	REQUEST_TIMEOUT_MS,
	WorkerExecutionContext,
} from "../env.ts";
import { InternalError, UnavailableError } from "../errors.ts";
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

function mapGatewayModels(
	entries: z.infer<typeof gatewayModelsSchema>["data"],
	logoBaseUrl: string,
): ModelInfo[] {
	const trimmedLogoBase = logoBaseUrl.trim();
	const normalizedLogoBase = trimmedLogoBase
		? trimmedLogoBase.endsWith("/")
			? trimmedLogoBase
			: `${trimmedLogoBase}/`
		: "";

	return entries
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
				logoUrl: normalizedLogoBase
					? new URL(`logos/${provider.toLowerCase()}.svg`, normalizedLogoBase).toString()
					: null,
			};
		});
}

function readCachedModels(cacheKeyRequest: Request): Effect.Effect<ModelInfo[] | null> {
	return Effect.tryPromise({
		try: async () => {
			const cachedResponse = await caches.default.match(cacheKeyRequest);
			if (!cachedResponse) {
				return null;
			}
			const parsedCache = cachedModelsSchema.safeParse(await cachedResponse.json());
			return parsedCache.success ? parsedCache.data : null;
		},
		catch: (error) => {
			logEvent("warn", "model_catalog_cache_read_failed", {
				error: error instanceof Error ? error.message : String(error),
			});
			return null;
		},
	}).pipe(Effect.catch(() => Effect.succeed(null)));
}

export class ModelCatalogService extends Context.Service<
	ModelCatalogService,
	{
		readonly fetchAvailableModels: () => Effect.Effect<
			ModelInfo[],
			UnavailableError | InternalError,
			WorkerExecutionContext
		>;
	}
>()("aichat/ModelCatalogService") {}

export const ModelCatalogServiceLive = Layer.succeed(ModelCatalogService, {
	fetchAvailableModels: Effect.fn("ModelCatalogService.fetchAvailableModels")(function* () {
		const env = yield* CloudflareEnv;
		const ctx = yield* WorkerExecutionContext;
		const config = yield* getModelCatalogConfig(env);
		const cacheTtlSeconds = Math.max(1, Math.floor(config.cacheTtlHours * 3600));
		const cacheKeyRequest = new Request(MODEL_CATALOG_CACHE_URL, { method: "GET" });

		const cached = yield* readCachedModels(cacheKeyRequest);
		if (cached) {
			return cached;
		}

		const response = yield* Effect.tryPromise({
			try: () =>
				fetch(VERCEL_AI_GATEWAY_MODELS_URL, {
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				}),
			catch: (error) => {
				logEvent("error", "model_catalog_fetch_failed", {
					error: error instanceof Error ? error.message : String(error),
				});
				return new UnavailableError({ message: "could not load models" });
			},
		});
		if (!response.ok) {
			yield* Effect.promise(() => response.body?.cancel() ?? Promise.resolve());
			logEvent("error", "model_catalog_fetch_failed", { status: response.status });
			return yield* new UnavailableError({ message: "could not load models" });
		}

		const parsedCatalog = yield* Effect.tryPromise({
			try: async () => gatewayModelsSchema.parse(await response.json()),
			catch: (error) => {
				logEvent("error", "model_catalog_parse_failed", {
					error: error instanceof Error ? error.message : String(error),
				});
				return new UnavailableError({ message: "could not load models" });
			},
		});

		const models = mapGatewayModels(parsedCatalog.data, config.logoBaseUrl);

		ctx.waitUntil(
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
	}),
});
