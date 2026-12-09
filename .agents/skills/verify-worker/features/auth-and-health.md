# Auth and Health

## Sub-features

- **Liveness probe (`GET /health`)**: Unauthenticated health check returning `200` `{"status":"ok"}`. Trailing slashes (`/health/`) are normalized in `worker/src/index.ts`. Non-GET methods return `405` `{"error":{"code":"method-not-allowed","message":"method not allowed"}}`.
- **Firebase JWT authentication gate**: Every route other than `/health` calls `authenticateRequest(request, env)` (`worker/src/middleware/firebaseAuth.ts`) before route dispatch, verifying RS256 against Google's Firebase JWKS for project `aichat-8d4f3`.
- **User profile sync (`POST /auth/sync`)**: Upserts JWT claims into D1 `users` and returns the `SyncedUser` JSON object.
- **Unknown route handling**: Authenticated requests to unknown paths return `404` `{"error":{"code":"not-found","message":"not found"}}`.

## How to get to it (user POV)

1. Client checks `GET /health` to verify the backend is reachable.
2. Client sends `Authorization: Bearer <token>` on every API call and WebSocket upgrade.
3. On sign-in, client calls `POST /auth/sync` so the `users` row exists in D1 before uploading files or creating chats.

## Driving it with curl / WebSocket

```bash
curl -i "${BASE_URL}/health"
curl -i -X POST "${BASE_URL}/health"
curl -i "${BASE_URL}/models"
curl -i "${BASE_URL}/models" -H "Authorization: Bearer invalid.jwt.token"
curl -i -X POST "${BASE_URL}/auth/sync" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"
```

Verify the D1 `users` row:

```bash
cd worker && npx cf d1 raw aichat-db --local --persist-to "$WORKER_STATE_DIR" \
  --sql "SELECT uid, email, provider, email_verified, is_anonymous, updated_at FROM users;"
```

## Gotchas

- **Auth runs before route matching**: Unauthenticated requests to `/does-not-exist` return `401 unauthenticated`, not `404`.
- **Foreign-key dependency**: `chats.userId` and `files.userId` reference `users(uid)`. Skipping `POST /auth/sync` causes subsequent `POST /files` or completed chat turns to fail with a foreign-key constraint error.
- **Live JWKS network call**: `firebaseAuth.ts` fetches Google's JWKS over HTTPS; offline environments return `503 unavailable`.
