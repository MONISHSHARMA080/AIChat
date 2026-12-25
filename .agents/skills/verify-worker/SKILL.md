---
name: verify-worker
description: End-to-end runtime verification for the AIChat Cloudflare Worker backend (worker/) against a live local cf dev instance, proving health, Firebase auth gating, user sync, model catalog, RevenueCat usage, R2 file upload/download, ChatAgent WebSocket streaming, and D1/DO persistence with saved evidence.
---

# Verify Worker

`cd worker && npm run check` proves formatting, lint, and types, not that the Worker handles real HTTP/WebSocket traffic or persists state in D1, R2, and Durable Object SQLite. Run this skill after changing routes, auth, storage, billing, or `ChatAgent`.

Read the relevant feature guide before driving a specific surface:

- [Feature Index](features/README.md) — full map of user-facing Worker endpoints and prerequisites
- [Auth and Health](features/auth-and-health.md) — `GET /health`, Firebase JWT gate, `POST /auth/sync`
- [Models and Usage](features/models-and-usage.md) — `GET /models` (Vercel AI Gateway catalog + cache) and `GET /usage` (RevenueCat coin balance)
- [Files and R2](features/files-r2.md) — `POST /files` multipart upload, `POST /files/download`, R2 + D1 side effects
- [Chat Streaming and Persistence](features/chat-streaming-and-persistence.md) — WebSocket `/agents/chat-agent`, tools, billing queue, `POST /chats/list`, `POST /chats/messages/list`

## Launch

1. **Static gate first** (must exit `0` before booting):

   ```bash
   cd worker && npm run check
   ```

2. **Check `worker/.dev.vars`** (required for authenticated billing and chat turns; do not commit):

   `worker/cloudflare.config.ts` declares two secrets (`AI_GATEWAY_API_KEY`, `REVENUECAT_SECRET_API_KEY`) and ships `REVENUECAT_PROJECT_ID` as `"proj_replace_me"`. Ensure `worker/.dev.vars` sets real values when testing `/usage` or `/agents/chat-agent`:

   ```dotenv
   AI_GATEWAY_API_KEY=...
   REVENUECAT_SECRET_API_KEY=...
   REVENUECAT_PROJECT_ID=...
   ```

   - `GET /health`, auth-gate `401` checks, `POST /auth/sync`, `GET /models`, `POST /files`, `POST /files/download`, `POST /chats/list`, and `POST /chats/messages/list` work without `AI_GATEWAY_API_KEY` or `REVENUECAT_SECRET_API_KEY`.
   - `GET /usage` requires `REVENUECAT_SECRET_API_KEY` and a real `REVENUECAT_PROJECT_ID`.
   - WebSocket `/agents/chat-agent` turns require `AI_GATEWAY_API_KEY`, `REVENUECAT_SECRET_API_KEY`, a real `REVENUECAT_PROJECT_ID`, and a user coin balance `> 0`.

3. **Prepare isolated run variables, evidence directory, and local D1 schema**:

   `cf dev` stores local D1/R2/DO state in `worker/.cloudflare/state/v3` by default and listens on port `5173`. Allocate a dedicated port and `--persist-to` directory per verification run so you never collide with a developer's running server:

   ```bash
   export RUN_ID="verify-$(date -u +%Y%m%dT%H%M%SZ)-$$"
   export WORKER_PORT="${WORKER_PORT:-5174}"
   export BASE_URL="http://127.0.0.1:${WORKER_PORT}"
   export WS_URL="ws://127.0.0.1:${WORKER_PORT}"
   export EVIDENCE_DIR="/tmp/verify-worker-evidence/${RUN_ID}"
   export WORKER_STATE_DIR="/tmp/verify-worker-state-${RUN_ID}"
   mkdir -p "$EVIDENCE_DIR" "$WORKER_STATE_DIR"
   ```

   Apply `worker/migrations/0001_init.sql` to the local `aichat-db` D1 database inside `$WORKER_STATE_DIR` before booting:

   ```bash
   (cd worker && npx cf d1 migrations apply aichat-db --local --persist-to "$WORKER_STATE_DIR") \
     | tee "$EVIDENCE_DIR/00-d1-migrations.log"
   ```

4. **Start the local Worker and record its PID**:

   ```bash
   (cd worker && npx cf dev --port "$WORKER_PORT" --persist-to "$WORKER_STATE_DIR") \
     > "$EVIDENCE_DIR/00-worker-dev.log" 2>&1 &
   export WORKER_PID=$!
   echo "$WORKER_PID" > "$EVIDENCE_DIR/worker.pid"
   ```

5. **Wait for readiness** (process alive + `GET /health` returns HTTP `200` with `{"status":"ok"}`):

   ```bash
   for i in $(seq 1 30); do
     if ! kill -0 "$WORKER_PID" 2>/dev/null; then
       echo "Worker exited early; see $EVIDENCE_DIR/00-worker-dev.log" >&2
       exit 1
     fi
     if curl -fsS "${BASE_URL}/health" 2>/dev/null | grep -qx '{"status":"ok"}'; then
       echo "Worker ready on ${BASE_URL} (PID ${WORKER_PID})"
       break
     fi
     sleep 1
   done
   ```

## Doctor

Run this read-only check before the first drive and after any unexpected failure:

```bash
set -euo pipefail
kill -0 "$WORKER_PID"

HEALTH_STATUS=$(curl -sS -o "$EVIDENCE_DIR/doctor-health.json" -w '%{http_code}' "${BASE_URL}/health")
test "$HEALTH_STATUS" = "200"
grep -qx '{"status":"ok"}' "$EVIDENCE_DIR/doctor-health.json"

METHOD_STATUS=$(curl -sS -X POST -o "$EVIDENCE_DIR/doctor-health-post.json" -w '%{http_code}' "${BASE_URL}/health")
test "$METHOD_STATUS" = "405"

AUTH_GATE_STATUS=$(curl -sS -o "$EVIDENCE_DIR/doctor-auth-gate.json" -w '%{http_code}' "${BASE_URL}/models")
test "$AUTH_GATE_STATUS" = "401"
grep -q '"code":"unauthenticated"' "$EVIDENCE_DIR/doctor-auth-gate.json"

MIGRATION_CHECK=$(cd worker && npx cf d1 raw aichat-db --local --persist-to "$WORKER_STATE_DIR" \
  --sql "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('users','chats','files') ORDER BY name;")
echo "$MIGRATION_CHECK" > "$EVIDENCE_DIR/doctor-d1-tables.json"
echo "$MIGRATION_CHECK" | grep -q '"users"'
echo "$MIGRATION_CHECK" | grep -q '"chats"'
echo "$MIGRATION_CHECK" | grep -q '"files"'

echo "Doctor OK: PID=${WORKER_PID} BASE_URL=${BASE_URL}"
```

For authenticated drives, verify `$FIREBASE_ID_TOKEN` is set (a real, non-expired Firebase ID token for project `aichat-8d4f3`):

```bash
test -n "${FIREBASE_ID_TOKEN:-}" || { echo "Set FIREBASE_ID_TOKEN for project aichat-8d4f3 before authenticated drives" >&2; exit 1; }
```

## Drive

Run in dependency order (`POST /auth/sync` must precede `POST /files` and `/agents/chat-agent` because `files.userId` and `chats.userId` reference `users(uid)`):

1. **Auth sync** (`features/auth-and-health.md`):

   ```bash
   curl -sS -D "$EVIDENCE_DIR/01-auth-sync.headers" -o "$EVIDENCE_DIR/01-auth-sync.json" \
     -X POST "${BASE_URL}/auth/sync" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"
   USER_UID=$(jq -r '.uid' "$EVIDENCE_DIR/01-auth-sync.json")
   ```

2. **Model catalog and coin usage** (`features/models-and-usage.md`):

   ```bash
   curl -sS -D "$EVIDENCE_DIR/02-models.headers" -o "$EVIDENCE_DIR/02-models.json" \
     "${BASE_URL}/models" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"
   MODEL_ID="${MODEL_ID:-$(jq -r '.models[0].id' "$EVIDENCE_DIR/02-models.json")}"

   curl -sS -D "$EVIDENCE_DIR/03-usage.headers" -o "$EVIDENCE_DIR/03-usage.json" \
     "${BASE_URL}/usage" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"
   ```

3. **File upload and byte-exact download** (`features/files-r2.md`):

   ```bash
   printf 'verify-worker-probe-%s\n' "$RUN_ID" > "$WORKER_STATE_DIR/probe.txt"
   curl -sS -D "$EVIDENCE_DIR/04-file-upload.headers" -o "$EVIDENCE_DIR/04-file-upload.json" \
     -X POST "${BASE_URL}/files" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
     -F "file=@${WORKER_STATE_DIR}/probe.txt;type=text/plain"
   FILE_ID=$(jq -r '.id' "$EVIDENCE_DIR/04-file-upload.json")

   curl -sS -D "$EVIDENCE_DIR/05-file-download.headers" -o "$EVIDENCE_DIR/05-file-download.bin" \
     -X POST "${BASE_URL}/files/download" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
     -H "Content-Type: application/json" \
     -d "{\"fileId\":\"${FILE_ID}\"}"
   cmp "$WORKER_STATE_DIR/probe.txt" "$EVIDENCE_DIR/05-file-download.bin"
   ```

4. **ChatAgent WebSocket turn, chat list, and DO message history** (`features/chat-streaming-and-persistence.md`):

   Requires Node `>= 22.23.0` (matches `worker/package.json` `engines.node`) for built-in `WebSocket` with `{ headers }`:

   ```bash
   node -e '
     const fs = require("node:fs");
     const ws = new WebSocket(`${process.env.WS_URL}/agents/chat-agent`, {
       headers: { Authorization: `Bearer ${process.env.FIREBASE_ID_TOKEN}` },
     });
     const requestId = crypto.randomUUID();
     const userMessageId = crypto.randomUUID();
     const frames = [];
     let chatId = null;

     ws.addEventListener("open", () => {
       const body = JSON.stringify({
         messages: [{
           id: userMessageId,
           role: "user",
           parts: [
             { type: "text", text: "Reply with the exact word PONG." },
             { type: "file", mediaType: "text/plain", filename: "probe.txt", url: `/files/${process.env.FILE_ID}` },
           ],
         }],
         model: process.env.MODEL_ID,
         trigger: "submit-message",
       });
       ws.send(JSON.stringify({
         type: "cf_agent_use_chat_request",
         id: requestId,
         init: { method: "POST", body },
       }));
     });

     ws.addEventListener("message", (event) => {
       const frame = JSON.parse(String(event.data));
       frames.push(frame);
       if (frame.type === "cf_agent_identity" && typeof frame.name === "string") {
         chatId = frame.name.split(":")[1] || null;
       }
       if (frame.type === "cf_agent_use_chat_response" && frame.id === requestId && frame.done) {
         fs.writeFileSync(`${process.env.EVIDENCE_DIR}/06-ws-frames.json`, JSON.stringify({ chatId, requestId, frames }, null, 2));
         ws.close(1000, "done");
       }
     });

     ws.addEventListener("error", (err) => { console.error(err); process.exit(1); });
   '
   CHAT_ID=$(jq -r '.chatId' "$EVIDENCE_DIR/06-ws-frames.json")

   curl -sS -D "$EVIDENCE_DIR/07-chats-list.headers" -o "$EVIDENCE_DIR/07-chats-list.json" \
     -X POST "${BASE_URL}/chats/list" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
     -H "Content-Type: application/json" \
     -d '{"limit":10}'

   curl -sS -D "$EVIDENCE_DIR/08-chat-messages.headers" -o "$EVIDENCE_DIR/08-chat-messages.json" \
     -X POST "${BASE_URL}/chats/messages/list" \
     -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
     -H "Content-Type: application/json" \
     -d "{\"chatId\":\"${CHAT_ID}\"}"
   ```

## Evidence

Store all proof artifacts under `/tmp/verify-worker-evidence/<run-id>/` (`$EVIDENCE_DIR`). Never delete `$EVIDENCE_DIR` during cleanup.

- Exercise real HTTP/WebSocket routes through `cf dev` — never bypass `firebaseAuth.ts` or write directly to D1/R2 to fake a result.
- Capture both request outputs (`*.headers`, `*.json`, `*.bin`, `06-ws-frames.json`) and storage side effects:
  - **D1 side effects** (`cf d1 raw --local`):
    ```bash
    (cd worker && npx cf d1 raw aichat-db --local --persist-to "$WORKER_STATE_DIR" \
      --sql "SELECT uid, provider, updated_at FROM users WHERE uid = '${USER_UID}';") \
      > "$EVIDENCE_DIR/09-d1-users.json"

    (cd worker && npx cf d1 raw aichat-db --local --persist-to "$WORKER_STATE_DIR" \
      --sql "SELECT id, userId, title, modelId, lastMessageText FROM chats WHERE id = '${CHAT_ID}';") \
      > "$EVIDENCE_DIR/10-d1-chats.json"

    (cd worker && npx cf d1 raw aichat-db --local --persist-to "$WORKER_STATE_DIR" \
      --sql "SELECT id, chatId, userId, name, mimeType, size, r2Key FROM files WHERE id = '${FILE_ID}';") \
      > "$EVIDENCE_DIR/11-d1-files.json"
    ```
    Confirm `files.chatId` updated from `NULL` to `$CHAT_ID` after the completed turn.
  - **R2 side effects**:
    ```bash
    (cd worker && npx cf r2 objects list --bucket-name aichat-files --local --persist-to "$WORKER_STATE_DIR") \
      > "$EVIDENCE_DIR/12-r2-objects.json"
    ```
  - **DO SQLite side effects**: `08-chat-messages.json` (served from `ChatAgent`'s `/get-messages` with `Cache-Control: private, no-store`) must contain both `user` and `assistant` `UIMessage` entries.
  - **Worker logs**: keep `00-worker-dev.log` and confirm zero `unhandled_worker_error` or `chat_turn_save_failed` lines.
- If a prerequisite is missing (no `FIREBASE_ID_TOKEN`, missing `REVENUECAT_SECRET_API_KEY`, or zero coin balance), record the blocked check honestly; never weaken assertions.

## Cleanup

Kill only the `cf dev` PID started by this run (never `pkill node` or `pkill cf`) and remove scratch state while preserving `$EVIDENCE_DIR`:

```bash
if [ -f "$EVIDENCE_DIR/worker.pid" ]; then
  PID_TO_STOP=$(cat "$EVIDENCE_DIR/worker.pid")
  kill -TERM "$PID_TO_STOP" 2>/dev/null || true
  for i in $(seq 1 10); do
    kill -0 "$PID_TO_STOP" 2>/dev/null || break
    sleep 0.5
  done
  kill -KILL "$PID_TO_STOP" 2>/dev/null || true
fi

rm -rf "$WORKER_STATE_DIR"
ls -la "$EVIDENCE_DIR"
```
