import { Effect } from "effect";
import { upsertUser } from "../repositories/userRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleSyncUserRequest(user: AuthUser) {
	return Effect.gen(function* () {
		const syncedUser = yield* upsertUser(user);
		return Response.json(syncedUser);
	});
}
