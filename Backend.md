### AiChat Backend

Cloudflare Worker in `worker/` for chatting with any LLM through Vercel AI Gateway with tools and file attachments.

### Architecture

* **`ChatAgent` (`extends AIChatAgent` from `@cloudflare/ai-chat`)** — owns chat turns, WebSocket streaming, resumable streams, eviction recovery, and durable message storage in DO SQLite (addressed by `${uid}:${chatId}`). Do not cap `maxPersistedMessages` or mirror messages into D1.
* **D1** — holds only the cross-chat `chats` index for pagination and ownership checks. A `chats` row is created only after the first turn succeeds (no empty ghost chats).
* **R2** — holds file bytes and `customMetadata.name` under `users/{uid}/files/{fileId}`. Users upload via `POST /files` and reference `/files/{fileId}` in chat messages; `POST /files/download` (`{ fileId }`) streams downloads directly from R2; `ChatAgent` hydrates recent `/files/{fileId}` parts for the model and exposes file tools derived from chat messages and R2.
* **Worker `fetch()`** — authenticates via Firebase `Authorization: Bearer` header on all routes (including WebSocket upgrades). Static endpoints with JSON request bodies: `GET /health`, `GET /usage`, `GET /models`, `POST /chats` (`{ limit?, cursor? }`), `POST /chats/messages` (`{ chatId }`), `POST /files` (multipart `file`), `POST /files/download` (`{ fileId }`), and WebSocket `GET /agents/chat-agent` (optional `X-Chat-Id` header for an existing chat). `POST /chats/messages` checks ownership in D1 and streams directly from the DO's `/get-messages`.
* **Billing** — checks RevenueCat coin balance (`> 0`) before a turn, stops multi-step runs once step spend reaches remaining budget, and enqueues cost deduction via `this.queue("deductTurnCoins", ...)` in `onChatResponse`.

### Conventions

* Check installed docs in `worker/node_modules/agents/docs/` and `worker/node_modules/ai/docs/` instead of guessing APIs.
* Layered layout: `middleware/`, `repositories/`, `services/`, `agents/`, plus `http.ts` and `index.ts`. Keep `ChatAgent` thin — SQL in `repositories/`, billing/models/media in `services/`.
