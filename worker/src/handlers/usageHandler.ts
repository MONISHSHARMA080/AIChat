import { Effect } from "effect";
import { BillingService } from "../services/billingService.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleGetUsageRequest(user: AuthUser) {
	return Effect.gen(function* () {
		const billing = yield* BillingService;
		const usage = yield* billing.getUserUsage(user.uid);
		return Response.json(usage);
	});
}
