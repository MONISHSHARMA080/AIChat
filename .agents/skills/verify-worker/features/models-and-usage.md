# Models and Usage

## Sub-features

- **Model catalog (`GET /models`)**: Fetches `https://ai-gateway.vercel.sh/v1/models`, filters to language models, maps `{ id, name, description, pricing, reasoning, provider, logoUrl }`, and caches in `caches.default` for `MODEL_CACHE_TTL_HOURS` (default `6` hours).
- **Coin balance lookup (`GET /usage`)**: Calls RevenueCat v2 virtual currencies endpoint using `REVENUECAT_PROJECT_ID`, `REVENUECAT_SECRET_API_KEY`, and `REVENUECAT_COIN_CODE` (default `"COIN"`). Returns `{ synced, balance, balances }`.

## How to get to it (user POV)

1. Signed-in user opens the model picker → app calls `GET /models`.
2. Signed-in user checks remaining credits → app calls `GET /usage`.

## Driving it with curl / WebSocket

```bash
curl -sS -D "$EVIDENCE_DIR/models.headers" -o "$EVIDENCE_DIR/models.json" \
  "${BASE_URL}/models" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"
jq '{count: (.models | length), sample: .models[0]}' "$EVIDENCE_DIR/models.json"

curl -sS -D "$EVIDENCE_DIR/usage.headers" -o "$EVIDENCE_DIR/usage.json" \
  "${BASE_URL}/usage" \
  -H "Authorization: Bearer ${FIREBASE_ID_TOKEN}"
jq '.' "$EVIDENCE_DIR/usage.json"
```

## Gotchas

- **`REVENUECAT_PROJECT_ID` placeholder default**: `worker/cloudflare.config.ts` sets `proj_replace_me`. Unless overridden in `worker/.dev.vars`, `GET /usage` fails with `503` or returns `{ synced: false, balance: 0, balances: [] }` on `404`.
- **Missing `REVENUECAT_SECRET_API_KEY`**: Returns HTTP `500` (`internal`), not `503`.
- **`GET /models` does not require `AI_GATEWAY_API_KEY`**: It queries the public Vercel AI Gateway model list directly.
- **`logoUrl` is `null` by default** when `LOGO_BASE_URL` is empty.
