import { Effect, Option, Schema } from "effect";
import {
	CloudflareEnv,
	parsePositiveNumberEnv,
	REQUEST_TIMEOUT_MS,
	waitUntilEffect,
} from "../platform/env.ts";
import { errorMessage, InternalError, UnavailableError } from "../platform/errors.ts";

const VERCEL_AI_GATEWAY_MODELS_URL = "https://ai-gateway.vercel.sh/v1/models";
const MODEL_CATALOG_CACHE_URL = "https://cache.aichat.internal/ai-models/catalog-v2";

const gatewayModelsSchema = Schema.Struct({
	data: Schema.Array(
		Schema.Struct({
			id: Schema.NonEmptyString,
			name: Schema.NonEmptyString,
			description: Schema.optional(Schema.NullOr(Schema.String)),
			type: Schema.optional(Schema.NullOr(Schema.String)),
			pricing: Schema.optional(
				Schema.NullOr(
					Schema.Struct({
						input: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))),
						output: Schema.optional(Schema.NullOr(Schema.Union([Schema.String, Schema.Finite]))),
					}),
				),
			),
			reasoning_options: Schema.optional(
				Schema.NullOr(
					Schema.Array(
						Schema.Struct({
							type: Schema.String,
							values: Schema.optional(Schema.NullOr(Schema.Array(Schema.String))),
						}),
					),
				),
			),
		}),
	),
});

export interface ModelPricing {
	input: number;
	output: number;
}

export interface ModelInfo {
	id: string;
	name: string;
	description: string | null;
	pricing: ModelPricing | null;
	reasoning: readonly string[];
	provider: string;
	logoUrl: string | null;
}

const cachedModelsSchema = Schema.Array(
	Schema.Struct({
		id: Schema.String,
		name: Schema.String,
		description: Schema.NullOr(Schema.String),
		pricing: Schema.NullOr(Schema.Struct({ input: Schema.Finite, output: Schema.Finite })),
		reasoning: Schema.Array(Schema.String),
		provider: Schema.String,
		logoUrl: Schema.NullOr(Schema.String),
	}),
);

const priceSchema = Schema.Union([Schema.Finite, Schema.FiniteFromString]).check(
	Schema.isGreaterThanOrEqualTo(0),
);

const decodeGatewayModels = Schema.decodeUnknownEffect(gatewayModelsSchema);
const decodeCachedModelsOption = Schema.decodeUnknownOption(cachedModelsSchema);
const decodePriceOption = Schema.decodeUnknownOption(priceSchema);

const getModelCatalogConfig = Effect.fnUntraced(function* () {
	const env = yield* CloudflareEnv;
	const cacheTtlHours = yield* parsePositiveNumberEnv("MODEL_CACHE_TTL_HOURS", 6);
	const trimmedLogoBase = (env.LOGO_BASE_URL ?? "").trim();
	const logoBaseUrl = trimmedLogoBase
		? yield* Effect.try({
				try: () => new URL(trimmedLogoBase.endsWith("/") ? trimmedLogoBase : `${trimmedLogoBase}/`),
				catch: () => new InternalError({ message: "server misconfigured" }),
			}).pipe(
				Effect.tapError(() =>
					Effect.logError("invalid_environment").pipe(
						Effect.annotateLogs({ invalid: "LOGO_BASE_URL" }),
					),
				),
			)
		: null;
	return { cacheTtlHours, logoBaseUrl };
});

function parsePrice(value: string | number | null | undefined): number | null {
	if (value === null || value === undefined || (typeof value === "string" && value.trim() === "")) {
		return null;
	}
	return Option.getOrNull(decodePriceOption(value));
}

function mapGatewayModels(
	entries: (typeof gatewayModelsSchema)["Type"]["data"],
	logoBaseUrl: URL | null,
): ModelInfo[] {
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
				logoUrl: logoBaseUrl
					? new URL(`logos/${provider.toLowerCase()}.svg`, logoBaseUrl).toString()
					: null,
			};
		});
}

const readCachedModels = Effect.fnUntraced(
	function* (cacheKeyRequest: Request) {
		const cachedResponse = yield* Effect.tryPromise(() => caches.default.match(cacheKeyRequest));
		if (!cachedResponse) {
			return null;
		}
		const body = yield* Effect.tryPromise((): Promise<unknown> => cachedResponse.json());
		const parsedCache = decodeCachedModelsOption(body);
		return Option.isSome(parsedCache) ? parsedCache.value : null;
	},
	Effect.catch((error) =>
		Effect.logWarning("model_catalog_cache_read_failed").pipe(
			Effect.annotateLogs({ error: errorMessage(error) }),
			Effect.as(null),
		),
	),
);

const fetchGatewayModels = Effect.fnUntraced(function* () {
	const response = yield* Effect.tryPromise({
		try: () =>
			fetch(VERCEL_AI_GATEWAY_MODELS_URL, {
				signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
			}),
		catch: errorMessage,
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("model_catalog_fetch_failed").pipe(Effect.annotateLogs({ error })),
		),
		Effect.mapError(() => new UnavailableError({ message: "could not load models" })),
	);
	if (!response.ok) {
		yield* Effect.promise(() =>
			response.body ? response.body.cancel().catch(() => undefined) : Promise.resolve(),
		);
		yield* Effect.logError("model_catalog_fetch_failed").pipe(
			Effect.annotateLogs({ status: response.status }),
		);
		return yield* new UnavailableError({ message: "could not load models" });
	}
	const json = yield* Effect.tryPromise({
		try: (): Promise<unknown> => response.json(),
		catch: errorMessage,
	}).pipe(
		Effect.tapError((error) =>
			Effect.logError("model_catalog_parse_failed").pipe(Effect.annotateLogs({ error })),
		),
		Effect.mapError(() => new UnavailableError({ message: "could not load models" })),
	);
	return yield* decodeGatewayModels(json).pipe(
		Effect.tapError((error) =>
			Effect.logError("model_catalog_parse_failed").pipe(
				Effect.annotateLogs({ error: error.message }),
			),
		),
		Effect.mapError(() => new UnavailableError({ message: "could not load models" })),
	);
});

export const fetchAvailableModels = Effect.fn("fetchAvailableModels")(function* () {
	const config = yield* getModelCatalogConfig();
	const cacheTtlSeconds = Math.max(1, Math.floor(config.cacheTtlHours * 3600));
	const cacheKeyRequest = new Request(MODEL_CATALOG_CACHE_URL, { method: "GET" });

	const cached = yield* readCachedModels(cacheKeyRequest);
	if (cached) {
		return cached;
	}

	const parsedCatalog = yield* fetchGatewayModels();
	const models = mapGatewayModels(parsedCatalog.data, config.logoBaseUrl);

	yield* waitUntilEffect(
		Effect.tryPromise(() =>
			caches.default.put(
				cacheKeyRequest,
				new Response(JSON.stringify(models), {
					headers: {
						"Content-Type": "application/json",
						"Cache-Control": `public, max-age=${cacheTtlSeconds}`,
					},
				}),
			),
		).pipe(
			Effect.catch((error) =>
				Effect.logWarning("model_catalog_cache_write_failed").pipe(
					Effect.annotateLogs({ error: errorMessage(error) }),
				),
			),
		),
	);

	return models;
});
