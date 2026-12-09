import { Effect } from "effect";
import { ModelCatalogService } from "../services/modelCatalogService.ts";

export function handleListModelsRequest() {
	return Effect.gen(function* () {
		const modelCatalog = yield* ModelCatalogService;
		const models = yield* modelCatalog.fetchAvailableModels();
		return Response.json({ models });
	});
}
