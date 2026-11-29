export interface AuthUser {
	uid: string;
	email: string | null;
	displayName: string | null;
	photoUrl: string | null;
	phoneNumber: string | null;
	provider: string;
	emailVerified: boolean;
	isAnonymous: boolean;
}

export interface SyncedUser extends AuthUser {
	createdAt: number;
	updatedAt: number;
	lastSeenAt: number;
}
