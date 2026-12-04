import { Effect } from "effect";
import { BillingService } from "../services/billingService.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleGetUsageRequest(user: AuthUser) {
	return Effect.gen(function* () {
		const billing = yield* BillingService;
		return Response.json(yield* billing.getUserUsage(user.uid));
	});
}
