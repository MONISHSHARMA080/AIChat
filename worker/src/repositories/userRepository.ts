import { Context, Effect, Layer } from "effect";
import { CloudflareEnv } from "../env.ts";
import { InternalError } from "../errors.ts";
import { logEvent } from "../logger.ts";
import type { AuthUser, SyncedUser } from "../types/auth.ts";

interface UserRow {
	uid: string;
	email: string | null;
	display_name: string | null;
	photo_url: string | null;
	phone_number: string | null;
	provider: string;
	email_verified: number;
	is_anonymous: number;
	created_at: number;
	updated_at: number;
	last_seen_at: number;
}

const USER_COLUMNS =
	"uid, email, display_name, photo_url, phone_number, provider, email_verified, is_anonymous, created_at, updated_at, last_seen_at";

const UPSERT_USER_SQL = `INSERT INTO users (${USER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET email = excluded.email, display_name = excluded.display_name, photo_url = excluded.photo_url, phone_number = excluded.phone_number, provider = excluded.provider, email_verified = excluded.email_verified, is_anonymous = excluded.is_anonymous, updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at RETURNING ${USER_COLUMNS}`;

export class UserRepository extends Context.Service<
	UserRepository,
	{
		readonly upsertUser: (user: AuthUser) => Effect.Effect<SyncedUser, InternalError>;
	}
>()("aichat/UserRepository") {}

export const UserRepositoryLive = Layer.succeed(UserRepository, {
	upsertUser: Effect.fn("UserRepository.upsertUser")(function* (user: AuthUser) {
		const env = yield* CloudflareEnv;
		const now = Date.now();
		const row = yield* Effect.tryPromise({
			try: () =>
				env.DB.prepare(UPSERT_USER_SQL)
					.bind(
						user.uid,
						user.email,
						user.displayName,
						user.photoUrl,
						user.phoneNumber,
						user.provider,
						user.emailVerified ? 1 : 0,
						user.isAnonymous ? 1 : 0,
						now,
						now,
						now,
					)
					.first<UserRow>(),
			catch: (error) => {
				logEvent("error", "d1_upsert_user_failed", {
					uid: user.uid,
					error: error instanceof Error ? error.message : String(error),
				});
				return new InternalError({ message: "failed to sync user" });
			},
		});
		if (!row) {
			return yield* new InternalError({ message: "upsertUser did not return a row" });
		}
		return {
			uid: row.uid,
			email: row.email,
			displayName: row.display_name,
			photoUrl: row.photo_url,
			phoneNumber: row.phone_number,
			provider: row.provider,
			emailVerified: row.email_verified === 1,
			isAnonymous: row.is_anonymous === 1,
			createdAt: row.created_at,
			updatedAt: row.updated_at,
			lastSeenAt: row.last_seen_at,
		};
	}),
});
