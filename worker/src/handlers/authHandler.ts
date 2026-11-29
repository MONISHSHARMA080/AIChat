import { upsertUser } from "../repositories/userRepository.ts";
import type { AuthUser } from "../types/auth.ts";

export async function handleSyncUserRequest(env: Env, user: AuthUser): Promise<Response> {
	return Response.json(await upsertUser(env.DB, user));
}
