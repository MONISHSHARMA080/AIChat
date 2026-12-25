# Chat Streaming and Persistence

## Sub-features

- **WebSocket chat turn (`GET /agents/chat-agent`)**: Requires `Upgrade: websocket` and `Authorization: Bearer <token>`. Optional `X-Chat-Id` header resumes an existing chat owned by the user in D1 (rejects missing chats with `404` and IDs containing `:` with `400`). Without `X-Chat-Id`, creates a new UUID chat and routes to DO `${user.uid}:${chatId}`.
- **Streaming, tools, and billing (`ChatAgent`)**: Checks RevenueCat balance (`> 0`), hydrates recent `/files/{id}` parts, streams from Vercel AI Gateway with `listChatFiles`, `readChatFile`, and `createTextFile` tools, stops multi-step runs at budget limit, queues `deductTurnCoins`, and persists chat metadata + attachment links to D1 in `onChatResponse`.
- **Chat list (`POST /chats/list`)**: Accepts `{ limit?: 1..50, cursor?: { updatedAt, id } | null }` (empty body allowed, default `limit: 20`) and returns paginated D1 `chats`.
- **Chat messages (`POST /chats/messages/list`)**: Accepts `{ chatId }`, verifies ownership in D1, and proxies directly to the Durable Object's `/get-messages` with `Cache-Control: private, no-store`.

## How to get to it (user POV)

1. User opens a new or existing chat and sends a prompt (optionally with uploaded `/files/{id}` attachments) over WebSocket `/agents/chat-agent`.
2. Assistant streams `text-delta` chunks and optional tool calls until `done: true`.
3. User opens the chat list (`POST /chats/list`) or reloads conversation history (`POST /chats/messages/list`).

## Driving it with curl / WebSocket

```bash
# Non-WebSocket GET check (expect 400 invalid-argument: "websocket upgrade required")
curl -i "${BASE_URL}/agents/chat-agent" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"

# Invalid X-Chat-Id with colon (expect 400 invalid-argument)
curl -i "${BASE_URL}/agents/chat-agent" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
  -H "Upgrade: websocket" \
  -H "X-Chat-Id: bad:id"

# List chats (expect 200 { chats, nextCursor })
curl -sS -X POST "${BASE_URL}/chats/list" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"limit":10}'

# Fetch persisted messages for a known CHAT_ID (expect 200 UIMessage[])
curl -sS -X POST "${BASE_URL}/chats/messages/list" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "{\"chatId\":\"${CHAT_ID}\"}"
```

Use the Node WebSocket snippet in `SKILL.md` (`## Drive`, step 4) to execute a full live turn and capture `06-ws-frames.json`.

## Gotchas

- **Discovering new `chatId`**: `ChatAgent` does not emit `cf_agent_state`; extract `chatId` from the initial `cf_agent_identity` frame's `name` field (`${uid}:${chatId}`).
- **No ghost chats**: A D1 `chats` row is created only after `onChatResponse` succeeds with `result.status === "completed"`. Aborted or zero-balance turns do not appear in `POST /chats/list`.
- **Zero-balance gate**: If RevenueCat returns `balance <= 0` (or `REVENUECAT_PROJECT_ID` is still `proj_replace_me`), `onChatMessage` fails before streaming with `"insufficient credits"`.
