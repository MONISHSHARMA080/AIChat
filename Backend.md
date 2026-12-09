### AiChat Backend

Cloudflare Worker in `worker/` for chatting with any LLM through Vercel AI Gateway with tools and file attachments, built with Effect v4 (`effect`) for typed errors and dependency injection.

### Architecture

* **`ChatAgent` (`extends AIChatAgent` from `@cloudflare/ai-chat`)** — owns chat turns, WebSocket streaming, resumable streams, eviction recovery, and durable message storage in DO SQLite (addressed by `${user.uid}:${chatId}`). Do not cap `maxPersistedMessages` or mirror messages into D1.
* **D1** — holds global/cross-chat records only: `users`, `chats`, and `files`. Clients call `POST /auth/sync` to sync the user row; a `chats` row is created only after the first turn succeeds (no empty ghost chats).
* **R2** — holds file bytes under `users/{uid}/files/{fileId}`. Users upload via `POST /files` and reference `/files/{fileId}` in chat messages; `POST /files/download` (`{ fileId }`) streams downloads; `ChatAgent` hydrates recent `/files/{fileId}` parts for the model and exposes file tools for older/text files.
* **Worker `fetch()` + Effect `runtime.ts` + `handlers/`** — authenticates via Firebase `Authorization: Bearer` header on all routes (including WebSocket upgrades) using Effect `Context.Service` (`CloudflareEnv`, `WorkerExecutionContext`) and `Data.TaggedError` domain errors mapped at the HTTP boundary. Static endpoints with JSON request bodies: `GET /health`, `POST /auth/sync`, `GET /usage`, `GET /models`, `POST /chats` (`{ limit?, cursor? }`), `POST /chats/messages` (`{ chatId }`), `POST /files` (multipart `file`), `POST /files/download` (`{ fileId }`), and WebSocket `GET /agents/chat-agent` (optional `X-Chat-Id` header for an existing chat). `POST /chats/messages` checks ownership in D1 and streams directly from the DO's `/get-messages`.
* **Billing** — checks RevenueCat coin balance (`> 0`) before a turn, runs up to 25 agent steps, and deducts coins immediately after each step via RevenueCat (`${requestId}:step:${stepIndex}` idempotency key). On HTTP 422 shortfall, drains remaining balance with `${idempotencyKey}:fallback` before failing with `ResourceExhaustedError`; on transient `UnavailableError`, enqueues a retryable `deductTurnCoins` job. Any billing failure aborts the active stream, emits a UI stream error chunk to the client, and skips saving the turn.

### Conventions

* Check installed docs in `worker/node_modules/agents/docs/` and `worker/node_modules/ai/docs/` instead of guessing APIs.
* Layered layout: `types/`, `middleware/`, `handlers/`, `services/`, `repositories/`, `agents/`. Keep `ChatAgent` thin — SQL in `repositories/`, billing/models/media in `services/`.
