import { Context, Effect, Layer, Logger, Option, Schema } from "effect";
import {
	getModelCatalogConfig,
	REQUEST_TIMEOUT_MS,
	WorkerEnv,
	WorkerExecutionContext,
} from "../env.ts";
import { type ConfigError, DependencyUnavailableError } from "../errors.ts";
import type { ModelPricing } from "../types/chat.ts";

const VERCEL_AI_GATEWAY_MODELS_URL = "https://ai-gateway.vercel.sh/v1/models";
const MODEL_CATALOG_CACHE_URL = "https://cache.aichat.internal/ai-models/catalog-v2";

const GatewayModelsSchema = Schema.Struct({
	data: Schema.Array(
		Schema.Struct({
			id: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
			name: Schema.String.pipe(Schema.check(Schema.isMinLength(1))),
			description: Schema.optionalKey(Schema.NullishOr(Schema.String)),
			type: Schema.optionalKey(Schema.NullishOr(Schema.String)),
			pricing: Schema.optionalKey(
				Schema.NullishOr(
					Schema.Struct({
						input: Schema.optionalKey(
							Schema.NullishOr(Schema.Union([Schema.String, Schema.Number])),
						),
						output: Schema.optionalKey(
							Schema.NullishOr(Schema.Union([Schema.String, Schema.Number])),
						),
					}),
				),
			),
			reasoning_options: Schema.optionalKey(
				Schema.NullishOr(
					Schema.Array(
						Schema.Struct({
							type: Schema.String,
							values: Schema.optionalKey(Schema.NullishOr(Schema.Array(Schema.String))),
						}),
					),
				),
			),
		}),
	),
});

export interface ModelInfo {
	readonly id: string;
	readonly name: string;
	readonly description: string | null;
	readonly pricing: ModelPricing | null;
	readonly reasoning: readonly string[];
	readonly provider: string;
	readonly logoUrl: string | null;
}

const CachedModelsSchema = Schema.Array(
	Schema.Struct({
		id: Schema.String,
		name: Schema.String,
		description: Schema.NullOr(Schema.String),
		pricing: Schema.NullOr(Schema.Struct({ input: Schema.Number, output: Schema.Number })),
		reasoning: Schema.Array(Schema.String),
		provider: Schema.String,
		logoUrl: Schema.NullOr(Schema.String),
	}),
);

function parsePrice(value: string | number | null | undefined): number | null {
	if (value === null || value === undefined || value === "") {
		return null;
	}
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

function readCachedModels(
	cacheKeyRequest: Request,
): Effect.Effect<Option.Option<readonly ModelInfo[]>> {
	return Effect.gen(function* () {
		const cachedResponse = yield* Effect.tryPromise({
			try: () => caches.default.match(cacheKeyRequest),
			catch: (cause) => cause,
		});
		if (!cachedResponse) {
			return Option.none();
		}
		const json = yield* Effect.tryPromise({
			try: () => cachedResponse.json(),
			catch: (cause) => cause,
		});
		return Schema.decodeUnknownOption(CachedModelsSchema)(json);
	}).pipe(
		Effect.catch((cause) =>
			Effect.logWarning("model_catalog_cache_read_failed", {
				error: cause instanceof Error ? cause.message : String(cause),
			}).pipe(Effect.as(Option.none())),
		),
	);
}

function fetchGatewayModels(
	logoBaseUrl: string,
): Effect.Effect<ModelInfo[], DependencyUnavailableError> {
	return Effect.gen(function* () {
		const response = yield* Effect.tryPromise({
			try: () =>
				fetch(VERCEL_AI_GATEWAY_MODELS_URL, {
					signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
				}),
			catch: (cause) => new DependencyUnavailableError({ message: "could not load models", cause }),
		});
		if (!response.ok) {
			yield* Effect.tryPromise({
				try: () => response.body?.cancel() ?? Promise.resolve(),
				catch: () => undefined,
			}).pipe(Effect.ignore);
			return yield* new DependencyUnavailableError({ message: "could not load models" });
		}

		const json = yield* Effect.tryPromise({
			try: () => response.json(),
			catch: (cause) => new DependencyUnavailableError({ message: "could not load models", cause }),
		});
		const parsedCatalog = yield* Schema.decodeUnknownEffect(GatewayModelsSchema)(json).pipe(
			Effect.mapError(
				(cause) => new DependencyUnavailableError({ message: "could not load models", cause }),
			),
		);

		const trimmedLogoBase = logoBaseUrl.trim();
		const normalizedLogoBase = trimmedLogoBase
			? trimmedLogoBase.endsWith("/")
				? trimmedLogoBase
				: `${trimmedLogoBase}/`
			: "";

		return parsedCatalog.data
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
	});
}

export class ModelCatalogService extends Context.Service<
	ModelCatalogService,
	{
		readonly fetchAvailableModels: () => Effect.Effect<
			readonly ModelInfo[],
			DependencyUnavailableError | ConfigError
		>;
	}
>()("ModelCatalogService") {
	static readonly layer = Layer.effect(
		ModelCatalogService,
		Effect.gen(function* () {
			const env = yield* WorkerEnv;
			const ctx = yield* WorkerExecutionContext;

			return {
				fetchAvailableModels: Effect.fn("ModelCatalogService.fetchAvailableModels")(function* () {
					const config = yield* getModelCatalogConfig(env);
					const cacheTtlSeconds = Math.max(1, Math.floor(config.cacheTtlHours * 3600));
					const cacheKeyRequest = new Request(MODEL_CATALOG_CACHE_URL, { method: "GET" });

					const cached = yield* readCachedModels(cacheKeyRequest);
					if (Option.isSome(cached)) {
						return cached.value;
					}

					const models = yield* fetchGatewayModels(config.logoBaseUrl);

					ctx.waitUntil(
						Effect.runPromise(
							Effect.tryPromise({
								try: () =>
									caches.default.put(
										cacheKeyRequest,
										new Response(JSON.stringify(models), {
											headers: {
												"Content-Type": "application/json",
												"Cache-Control": `public, max-age=${cacheTtlSeconds}`,
											},
										}),
									),
								catch: (cause) => cause,
							}).pipe(
								Effect.catch((cause) =>
									Effect.logWarning("model_catalog_cache_write_failed", {
										error: cause instanceof Error ? cause.message : String(cause),
									}),
								),
								Effect.provide(Logger.layer([Logger.consoleJson])),
							),
						),
					);

					return models;
				}),
			};
		}),
	);
}
