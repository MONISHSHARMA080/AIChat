# Worker Feature Map

User-facing HTTP and WebSocket surfaces exposed by `worker/src/index.ts`.

| Feature | Routes | Primary Source | Prerequisites | Guide |
| --- | --- | --- | --- | --- |
| Auth and Health | `GET /health`, Firebase JWT gate, `POST /auth/sync` | `src/index.ts`, `src/middleware/firebaseAuth.ts`, `src/handlers/authHandler.ts`, `src/repositories/userRepository.ts` | Local D1 migration applied; `FIREBASE_ID_TOKEN` (project `aichat-8d4f3`) for `/auth/sync` | [auth-and-health.md](auth-and-health.md) |
| Models and Usage | `GET /models`, `GET /usage` | `src/handlers/modelsHandler.ts`, `src/services/modelCatalogService.ts`, `src/handlers/usageHandler.ts`, `src/services/billingService.ts` | `FIREBASE_ID_TOKEN`; `/usage` also requires `REVENUECAT_SECRET_API_KEY` and real `REVENUECAT_PROJECT_ID` in `.dev.vars` | [models-and-usage.md](models-and-usage.md) |
| Files and R2 | `POST /files`, `POST /files/download` | `src/handlers/filesHandler.ts`, `src/services/chatMediaService.ts`, `src/repositories/chatRepository.ts` | `FIREBASE_ID_TOKEN`, local D1 migration applied, user synced via `POST /auth/sync` | [files-r2.md](files-r2.md) |
| Chat Streaming and Persistence | `GET /agents/chat-agent` (WebSocket), `POST /chats/list`, `POST /chats/messages/list` | `src/handlers/chatAgentHandler.ts`, `src/agents/chatAgent.ts`, `src/agents/tools.ts`, `src/handlers/chatListHandler.ts`, `src/handlers/chatMessagesHandler.ts` | `FIREBASE_ID_TOKEN`, user synced, `AI_GATEWAY_API_KEY`, `REVENUECAT_SECRET_API_KEY`, real `REVENUECAT_PROJECT_ID`, coin balance `> 0` | [chat-streaming-and-persistence.md](chat-streaming-and-persistence.md) |
