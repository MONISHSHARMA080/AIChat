---
name: verify-worker
description: Verify Cloudflare Worker changes end-to-end against a running local worker instance, checking health, auth, models, file upload/download, chat streaming, and D1 persistence.
---

# Verify Worker

A green `npm run check` proves types and lint pass, not that the worker handles real requests. Run this flow after changing routes, auth, storage, billing, or `ChatAgent`.

## 1. Static checks

```bash
cd worker && npm run check
```

Must pass with zero formatting, lint, or type errors.

## 2. Boot local worker

```bash
cd worker && npm run dev
```

Confirm the server is listening (default `http://localhost:5173`).

## 3. Probe real endpoints

- **Health (no auth):**
  ```bash
  curl -i http://localhost:5173/health
  ```
  Expect `200` with `{"status":"ok"}`.

- **Auth gate (no token):**
  ```bash
  curl -i http://localhost:5173/models
  ```
  Expect `401` with `{"error":{"code":"unauthenticated",...}}`.

- **Authenticated routes (with a real Firebase ID token in `$TOKEN`):**
  - `POST /auth/sync` → `200` and user row exists in D1.
  - `GET /models` → `200` with non-empty `models` array.
  - `POST /files` (multipart `file`) → `201` with `{ id, name, mimeType, size, url }`.
  - `POST /files/download` with `{"fileId":"<id>"}` → `200` with exact uploaded bytes.
  - WebSocket `/agents/chat-agent` → send `cf_agent_use_chat_request`, observe `text-delta` chunks, `done: true`, and `cf_agent_state` with persisted chat metadata.
  - `POST /chats` and `POST /chats/messages` → confirm persisted chat and messages match the turn.

## 4. Clean up

Stop the local `npm run dev` process started for verification and report the exact commands run and observed responses.
