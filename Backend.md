### AiChat Backend

Cloudflare Worker in `worker/` for chatting with any LLM through Vercel AI Gateway with tools and file attachments, built with Effect v4 (`effect`) for typed errors, `effect/Schema` validation, and dependency injection.

### Architecture

* **`ChatAgent` (`extends AIChatAgent` from `@cloudflare/ai-chat`)** in `src/chat/agent.ts` owns chat turns, WebSocket streaming, resumable streams, eviction recovery, and durable message storage in DO SQLite (addressed by `${user.uid}:${chatId}`). Do not cap `maxPersistedMessages` or mirror messages into D1.
* **D1** holds global and cross-chat records only (`users`, `chats`, `files`). Clients call `POST /auth/sync` to sync the user row; a `chats` row is created only after the first turn succeeds (no empty ghost chats).
* **R2** holds file bytes under `users/{uid}/files/{fileId}`. Users upload via `POST /files` and reference `/files/{fileId}` in chat messages; `POST /files/download` (`{ fileId }`) streams downloads; `ChatAgent` hydrates recent `/files/{fileId}` parts for the model and exposes file tools in `src/chat/tools.ts` for older and text files.
* **Worker `fetch()` + Effect `src/platform/runtime.ts`** authenticates via Firebase `Authorization: Bearer` header on all routes (including WebSocket upgrades) using Effect `Context.Service` (`CloudflareEnv`, `WorkerExecutionContext`), `effect/Schema` decoding, and `Schema.TaggedError` domain errors mapped at the HTTP boundary. Static endpoints with JSON request bodies are `GET /health`, `POST /auth/sync`, `GET /usage`, `GET /models`, `POST /chats/list` (`{ limit?, cursor? }`), `POST /chats/messages/list` (`{ chatId }`), `POST /files` (multipart `file`), `POST /files/download` (`{ fileId }`), and WebSocket `GET /agents/chat-agent` (optional `X-Chat-Id` header for an existing chat). `POST /chats/messages/list` checks ownership in D1 and streams directly from the DO `/get-messages` endpoint.
* **Billing** (`src/billing/revenuecat.ts`) checks RevenueCat coin balance (`> 0`) before a turn, runs up to 25 agent steps, and deducts coins immediately after each step via RevenueCat (`${requestId}:step:${stepIndex}` idempotency key). On HTTP 422 shortfall, it drains remaining balance with `${idempotencyKey}:fallback` before failing with `ResourceExhaustedError`; on transient `UnavailableError`, it enqueues a retryable `deductTurnCoins` job. Any billing failure aborts the active stream, emits a UI stream error chunk to the client, and skips saving the turn.

### Conventions

* Check installed docs in `worker/node_modules/agents/docs/`, `worker/node_modules/ai/docs/`, and `worker/node_modules/effect/AGENTS.md` instead of guessing APIs.
* Domain-organized layout under `worker/src/`:
  * `src/platform/` (`d1.ts`, `env.ts`, `errors.ts`, `http.ts`, `runtime.ts`) shared Effect runtime, D1 wrapper, env helpers, `Schema.TaggedError` definitions, and JSON body parsing.
  * `src/auth/` (`firebase.ts`, `users.ts`) Firebase JWT verification with `effect/Schema` and D1 user sync.
  * `src/billing/` (`revenuecat.ts`) RevenueCat usage lookup, per-step coin deduction, and gateway cost extraction.
  * `src/models/` (`catalog.ts`) Vercel AI Gateway model catalog fetching (`{ defaultModels, models }`), Cache API caching with `MODEL_CACHE_TTL_HOURS` TTL validation via `waitUntilEffect`, shared by `GET /models` and `ChatAgent`.
  * `src/files/` (`storage.ts`, `handlers.ts`) R2/D1 file storage, message attachment hydration, and upload/download handlers.
  * `src/chat/` (`agent.ts`, `tools.ts`, `repository.ts`, `handlers.ts`) `ChatAgent` Durable Object, AI SDK tools, D1 chat persistence, and HTTP/WebSocket handlers.
* Keep `ChatAgent` thin and enforce module import boundaries via `worker/vite.config.ts`.
