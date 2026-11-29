import { getModelCatalogConfig } from "../env.ts";
import { resolveOrThrowUnavailable } from "../errors.ts";
import { fetchAvailableModels } from "../services/modelCatalogService.ts";

export async function handleListModelsRequest(env: Env, ctx: ExecutionContext): Promise<Response> {
	const config = getModelCatalogConfig(env);
	const models = await resolveOrThrowUnavailable(
		fetchAvailableModels({ ...config, ctx }),
		"could not load models",
	);
	return Response.json({ models });
}
