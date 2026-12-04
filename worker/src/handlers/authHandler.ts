import { Effect } from "effect";
import { UserRepository } from "../repositories/userRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export function handleSyncUserRequest(user: AuthUser) {
	return Effect.gen(function* () {
		const users = yield* UserRepository;
		return Response.json(yield* users.upsertUser(user));
	});
}
