import { Context, DateTime, Effect, Layer } from "effect";
import { D1 } from "../platform/d1.ts";
import { InternalError, UnauthenticatedError } from "../platform/errors.ts";
import type { AuthUser } from "./firebase.ts";

export interface SyncedUser extends AuthUser {
	createdAt: number;
	updatedAt: number;
	lastSeenAt: number;
}

export interface DeletedUser {
	deleted: true;
	deletedAt: number;
}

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

interface DeletedAtRow {
	deleted_at: number | null;
}

const USER_COLUMNS =
	"uid, email, display_name, photo_url, phone_number, provider, email_verified, is_anonymous, created_at, updated_at, last_seen_at";

const UPSERT_USER_SQL = `INSERT INTO users (${USER_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET email = excluded.email, display_name = excluded.display_name, photo_url = excluded.photo_url, phone_number = excluded.phone_number, provider = excluded.provider, email_verified = excluded.email_verified, is_anonymous = excluded.is_anonymous, updated_at = excluded.updated_at, last_seen_at = excluded.last_seen_at WHERE users.deleted_at IS NULL RETURNING ${USER_COLUMNS}`;

const CHECK_USER_DELETED_SQL = "SELECT deleted_at FROM users WHERE uid = ? LIMIT 1";

const SOFT_DELETE_USER_SQL =
	"INSERT INTO users (uid, email, display_name, photo_url, phone_number, provider, email_verified, is_anonymous, created_at, updated_at, last_seen_at, deleted_at) VALUES (?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET email = COALESCE(excluded.email, users.email), display_name = NULL, photo_url = NULL, phone_number = NULL, updated_at = excluded.updated_at, deleted_at = COALESCE(users.deleted_at, excluded.deleted_at) RETURNING deleted_at";

const SOFT_DELETE_USER_CHATS_SQL =
	"UPDATE chats SET deletedAt = ? WHERE userId = ? AND deletedAt IS NULL";

const SOFT_DELETE_USER_FILES_SQL =
	"UPDATE files SET deletedAt = ? WHERE userId = ? AND deletedAt IS NULL";

const DELETE_USER_MCP_SERVERS_SQL = "DELETE FROM mcp_servers WHERE userId = ?";

function makeSoftDeleteUser(d1: D1["Service"]) {
	return Effect.fn("UserRepository.softDeleteUser")(function* (user: AuthUser) {
		const now = DateTime.toEpochMillis(yield* DateTime.now);
		const results = yield* d1.run(
			"softDeleteUser",
			(db) =>
				db.batch<DeletedAtRow>([
					db
						.prepare(SOFT_DELETE_USER_SQL)
						.bind(
							user.uid,
							user.email,
							user.provider,
							user.emailVerified ? 1 : 0,
							user.isAnonymous ? 1 : 0,
							now,
							now,
							now,
							now,
						),
					db.prepare(SOFT_DELETE_USER_CHATS_SQL).bind(now, user.uid),
					db.prepare(SOFT_DELETE_USER_FILES_SQL).bind(now, user.uid),
					db.prepare(DELETE_USER_MCP_SERVERS_SQL).bind(user.uid),
				]),
			"failed to delete account",
		);
		const deletedAt = results[0]?.results[0]?.deleted_at ?? null;
		if (deletedAt === null) {
			yield* Effect.logError("d1_soft_delete_user_empty_result").pipe(
				Effect.annotateLogs({ uid: user.uid }),
			);
			return yield* new InternalError({ message: "failed to delete account" });
		}
		return { deleted: true, deletedAt } satisfies DeletedUser;
	});
}

export class UserRepository extends Context.Service<
	UserRepository,
	{
		readonly upsertUser: (
			user: AuthUser,
		) => Effect.Effect<SyncedUser, UnauthenticatedError | InternalError>;
		readonly isDeleted: (uid: string) => Effect.Effect<boolean, InternalError>;
		readonly softDeleteUser: (user: AuthUser) => Effect.Effect<DeletedUser, InternalError>;
	}
>()("aichat/auth/UserRepository") {
	static readonly layer = Layer.effect(
		UserRepository,
		Effect.gen(function* () {
			const d1 = yield* D1;

			const upsertUser = Effect.fn("UserRepository.upsertUser")(function* (user: AuthUser) {
				const now = DateTime.toEpochMillis(yield* DateTime.now);
				const row = yield* d1.run(
					"upsertUser",
					(db) =>
						db
							.prepare(UPSERT_USER_SQL)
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
					"failed to sync user",
				);
				if (!row) {
					return yield* new UnauthenticatedError({ message: "account deleted" });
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
				} satisfies SyncedUser;
			});

			const isDeleted = Effect.fn("UserRepository.isDeleted")(function* (uid: string) {
				const row = yield* d1.run(
					"isUserDeleted",
					(db) => db.prepare(CHECK_USER_DELETED_SQL).bind(uid).first<DeletedAtRow>(),
					"failed to check user status",
				);
				return row !== null && row.deleted_at !== null;
			});

			return UserRepository.of({
				upsertUser,
				isDeleted,
				softDeleteUser: makeSoftDeleteUser(d1),
			});
		}),
	);
}
