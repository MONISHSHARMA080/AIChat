import { Effect } from "effect";
import { fetchAvailableModels } from "../services/modelCatalogService.ts";

export function handleListModelsRequest() {
	return Effect.gen(function* () {
		const models = yield* fetchAvailableModels();
		return Response.json({ models });
	});
}
