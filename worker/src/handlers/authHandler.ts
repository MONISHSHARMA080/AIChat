import { Effect } from "effect";
import { UserRepository } from "../repositories/userRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleSyncUserRequest(user: AuthUser) {
	return Effect.gen(function* () {
		const userRepository = yield* UserRepository;
		const syncedUser = yield* userRepository.upsertUser(user);
		return Response.json(syncedUser);
	});
}
