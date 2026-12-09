import { Effect } from "effect";
import { getUserUsage } from "../services/billingService.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleGetUsageRequest(user: AuthUser) {
	return Effect.gen(function* () {
		const usage = yield* getUserUsage(user.uid);
		return Response.json(usage);
	});
}
