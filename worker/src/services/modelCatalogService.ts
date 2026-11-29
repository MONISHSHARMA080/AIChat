import { z } from "zod";
import { parsePositiveNumber, REQUEST_TIMEOUT_MS } from "../http.ts";

const VERCEL_AI_GATEWAY_MODELS_URL = "https://ai-gateway.vercel.sh/v1/models";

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
	pricing: { input: number; output: number } | null;
	reasoning: string[];
	provider: string;
	logoUrl: string | null;
}

function parsePrice(value: string | number | null | undefined): number | null {
	if (value === null || value === undefined || value === "") {
		return null;
	}
	const parsed = Number(value);
	return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

export async function fetchAvailableModels(env: Env): Promise<ModelInfo[]> {
	const cacheTtlHours = parsePositiveNumber(env.MODEL_CACHE_TTL_HOURS, "MODEL_CACHE_TTL_HOURS", 6);
	const cacheTtl = Math.max(1, Math.floor(cacheTtlHours * 3600));
	const response = await fetch(VERCEL_AI_GATEWAY_MODELS_URL, {
		cf: { cacheTtl, cacheEverything: true },
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (!response.ok) {
		await response.body?.cancel();
		throw new Error(`catalog request failed: ${response.status}`);
	}

	const parsed = gatewayModelsSchema.parse(await response.json());
	const trimmedLogoBase = (env.LOGO_BASE_URL ?? "").trim();
	const logoBase = trimmedLogoBase
		? trimmedLogoBase.endsWith("/")
			? trimmedLogoBase
			: `${trimmedLogoBase}/`
		: "";

	return parsed.data
		.filter((entry) => (entry.type ?? "language") === "language")
		.map((entry) => {
			const input = parsePrice(entry.pricing?.input);
			const output = parsePrice(entry.pricing?.output);
			const provider = entry.id.split("/")[0] || "other";
			const reasoning = (entry.reasoning_options ?? [])
				.filter((option) => option.type === "effort")
				.flatMap((option) => option.values ?? []);
			return {
				id: entry.id,
				name: entry.name,
				description: entry.description ?? null,
				pricing: input !== null && output !== null ? { input, output } : null,
				reasoning: [...new Set(reasoning)],
				provider,
				logoUrl: logoBase
					? new URL(`logos/${provider.toLowerCase()}.svg`, logoBase).toString()
					: null,
			};
		});
}
