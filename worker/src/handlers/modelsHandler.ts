import { Effect } from "effect";
import { ModelCatalogService } from "../services/modelCatalogService.ts";

export const handleListModelsRequest = Effect.gen(function* () {
	const catalog = yield* ModelCatalogService;
	return Response.json({ models: yield* catalog.fetchAvailableModels() });
});
