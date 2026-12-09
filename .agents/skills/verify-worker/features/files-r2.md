# Files and R2

## Sub-features

- **Multipart file upload (`POST /files`)**: Accepts `multipart/form-data` with field `file` (`1` byte to `10 MiB` / `10,485,760` bytes; rejects `Content-Length > 10 MiB + 64 KiB`). Writes bytes to R2 at `users/{uid}/files/{fileId}`, inserts D1 `files` row with `chatId = NULL` (rolling back R2 on D1 failure), and returns `201` `{ id, name, mimeType, size, url: "/files/<id>", createdAt }`.
- **Authenticated download (`POST /files/download`)**: Accepts JSON `{ "fileId": "<id>" }`, checks ownership in D1 (`WHERE id = ? AND userId = ?`), streams from R2 with `200`, `Content-Disposition: attachment; filename*=UTF-8''...`, `Cache-Control: private, no-store`, and `X-Content-Type-Options: nosniff`.

## How to get to it (user POV)

1. User attaches a file in the composer → app uploads via `POST /files` and embeds `/files/{fileId}` in the chat message.
2. User opens or downloads an uploaded or AI-generated file → app posts `{ "fileId": "<id>" }` to `POST /files/download`.

## Driving it with curl / WebSocket

```bash
printf 'hello-r2-%s\n' "$RUN_ID" > "$WORKER_STATE_DIR/upload.txt"

curl -sS -D "$EVIDENCE_DIR/file-upload.headers" -o "$EVIDENCE_DIR/file-upload.json" \
  -X POST "${BASE_URL}/files" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
  -F "file=@${WORKER_STATE_DIR}/upload.txt;type=text/plain"
FILE_ID=$(jq -r '.id' "$EVIDENCE_DIR/file-upload.json")

curl -sS -D "$EVIDENCE_DIR/file-download.headers" -o "$EVIDENCE_DIR/file-download.bin" \
  -X POST "${BASE_URL}/files/download" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
  -H "Content-Type: application/json" \
  -d "{\"fileId\":\"${FILE_ID}\"}"

cmp "$WORKER_STATE_DIR/upload.txt" "$EVIDENCE_DIR/file-download.bin"

# Missing file check (expect 404 not-found)
curl -i -X POST "${BASE_URL}/files/download" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}" \
  -H "Content-Type: application/json" \
  -d '{"fileId":"nonexistent-file-id"}'
```

## Gotchas

- **Requires `POST /auth/sync` first**: `files.userId` references `users(uid)`. Uploading before syncing fails with a D1 foreign-key error (and rolls back the R2 object).
- **Empty files are rejected**: `0`-byte uploads return `400 invalid-argument` (`"empty file"`).
- **Unattached files stay `chatId = NULL`** until referenced in a completed chat turn.
