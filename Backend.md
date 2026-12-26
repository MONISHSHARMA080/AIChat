### AiChat Backend

Cloudflare Worker in `worker/` for chatting with any LLM through Vercel AI Gateway with tools and file attachments, built with Effect v4 (`effect`) using `Context.Service` + `Layer` dependency injection, `effect/http` (`HttpClient`), `effect/Schema` validation, `Schema.TaggedError`, and `ManagedRuntime`.

### Architecture

* **`ChatAgent` (`extends AIChatAgent` from `@cloudflare/ai-chat`)** in `src/chat/agent.ts` owns chat turns, WebSocket streaming, resumable streams, eviction recovery, and durable message storage in DO SQLite (addressed by `${user.uid}:${chatId}`). It bridges into Effect via a per-DO `ManagedRuntime` built from `makeAppLayer(this.env, this.ctx)`. Do not cap `maxPersistedMessages` or mirror messages into D1.
* **D1** holds global and cross-chat records only (`users`, `chats`, `files`), accessed through the `D1` service (`src/platform/d1.ts`). Clients call `POST /auth/sync` to sync the user row; a `chats` row is created only after the first turn succeeds (no empty ghost chats).
* **R2** holds file bytes under `users/{uid}/files/{fileId}`, managed by `FileStorage` (`src/files/storage.ts`). Users upload via `POST /files` (with uninterruptible `Effect.onError` R2 rollback on D1 failure) and reference `/files/{fileId}` in chat messages; `POST /files/download` (`{ fileId }`) streams downloads; `ChatAgent` hydrates recent `/files/{fileId}` parts for the model and exposes file tools in `src/chat/tools.ts` for older and text files.
* **Worker `fetch()` + Effect `src/layers.ts` & `src/platform/runtime.ts`** composes `makePlatformLayer` (`CloudflareEnv`, `WorkerExecutionContext`, `FetchHttpClient.layer`, `jsonLoggerLayer`, `D1.layer`) with domain service layers (`FirebaseAuth`, `UserRepository`, `Billing`, `ModelCatalogService`, `FileStorage`, `ChatRepository`, `ChatSession`). Authenticates via Firebase `Authorization: Bearer` header on all routes (including WebSocket upgrades), decodes payloads with `effect/Schema`, and maps `Schema.TaggedError` domain errors at the HTTP boundary. Static endpoints with JSON request bodies are `GET /health`, `POST /auth/sync`, `GET /usage`, `GET /models`, `POST /chats/list` (`{ limit?, cursor? }`), `POST /chats/messages/list` (`{ chatId }`), `POST /files` (multipart `file`), `POST /files/download` (`{ fileId }`), and WebSocket `GET /agents/chat-agent` (optional `X-Chat-Id` header for an existing chat). `POST /chats/messages/list` checks ownership via `ChatRepository` and streams directly from the DO `/get-messages` endpoint via `ChatSession`.
* **Billing** (`src/billing/revenuecat.ts`, `Billing` service using `effect/http` `HttpClient` and `HttpClientResponse.matchStatus`) checks RevenueCat coin balance (`> 0`) before a turn, runs up to 25 agent steps, and deducts coins immediately after each step via RevenueCat (`${requestId}:step:${stepIndex}` idempotency key). On HTTP 422 shortfall, it drains remaining balance with `${idempotencyKey}:fallback` before failing with `ResourceExhaustedError`; on transient `UnavailableError`, it enqueues a retryable `deductTurnCoins` job. Any billing failure aborts the active stream, emits a UI stream error chunk to the client, and skips saving the turn.

### Conventions

* Check installed docs in `worker/node_modules/agents/docs/`, `worker/node_modules/ai/docs/`, and `worker/node_modules/effect/AGENTS.md` instead of guessing APIs.
* Domain-organized layout under `worker/src/`:
  * `src/platform/` (`d1.ts`, `env.ts`, `errors.ts`, `http.ts`, `runtime.ts`) shared Effect runtime, `D1` service, `CloudflareEnv` / `WorkerExecutionContext` layers, `Schema.TaggedError` definitions, and JSON body parsing.
  * `src/layers.ts` composes `makePlatformLayer` with all domain service layers into `makeAppLayer`.
  * `src/auth/` (`firebase.ts`, `users.ts`) `FirebaseAuth` JWT verification with `effect/Schema` and `UserRepository` D1 user sync.
  * `src/billing/` (`revenuecat.ts`) `Billing` service using `effect/http` `HttpClient` for RevenueCat usage lookup and per-step coin deduction, plus gateway cost extraction.
  * `src/models/` (`catalog.ts`) `ModelCatalogService` using `effect/http` `HttpClient` for Vercel AI Gateway model catalog fetching (`{ defaultModels, models }`) and Cache API caching via `waitUntilEffect`.
  * `src/files/` (`storage.ts`, `handlers.ts`) `FileStorage` service for R2/D1 file operations and message attachment hydration, plus upload/download handlers.
  * `src/chat/` (`agent.ts`, `tools.ts`, `repository.ts`, `session.ts`, `handlers.ts`) `ChatAgent` Durable Object, AI SDK tools, `ChatRepository` D1 persistence, `ChatSession` DO stub service, and HTTP/WebSocket handlers.
* Keep `ChatAgent` thin and enforce module import boundaries via `worker/vite.config.ts`.
