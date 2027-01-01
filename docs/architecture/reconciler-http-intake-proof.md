# Planning reconciler HTTP intake proof

`apps/api/test/reconciler-http-intake-proof.test.ts` exercises the planning
reconciler receiver across real Fastify HTTP parsing and durable local SQLite
enqueue without registering a production route or modifying the shared webhook
receiver.

## Test harness

The suite mounts a test-only Fastify instance on `127.0.0.1` port `0` and
mirrors the repository's raw-byte parser conventions from
`apps/api/src/webhook-ingress.ts`:

- Calls `scope.removeAllContentTypeParsers()` inside the route scope.
- Registers every media type in `ACCEPTED_WEBHOOK_CONTENT_TYPES`
  (`application/json` and `application/x-www-form-urlencoded`) with
  `{ parseAs: 'buffer', bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES }` and an identity
  parser callback that returns the received `Buffer` unchanged.
- Sets `bodyLimit: MAX_WEBHOOK_PAYLOAD_BYTES` on the test `POST` route.
- Uses a fixed synthetic reconciler identity (`planning-reconciler-test-app`)
  and synthetic current/previous keys (never real credentials or keys from
  other apps).
- Sends raw HTTP requests over loopback using `node:http` with explicit
  `Content-Length` headers and wire bytes.
- Passes the captured `Buffer` directly to `receiveReconcilerDeliveryLocally`
  with a temporary on-disk `LocalReconcilerOutbox`, then closes and reopens the
  SQLite database to inspect persisted rows.

## Covered cases

- Non-ASCII UTF-8 payloads (accented characters, CJK text, and emoji) are
  stored byte-for-byte across HTTP parsing and outbox reopen.
- Significant whitespace, tabs, CRLF (`\r\n`), and LF (`\n`) line endings are
  preserved identically without JSON decoding or re-serialization.
- A signature computed over differently serialized JSON is rejected with HTTP
  `401` and writes no row to either `reconciler_enqueue_intents` or
  `reconciler_dead_letters`.
- Missing, malformed, truncated, wrong-algorithm (`sha1=`), uppercase-hex,
  duplicated-header, and wrong-key signatures are rejected with no row in either
  table.
- Distinct `X-GitHub-Delivery` values with identical raw bodies produce one
  intent row per `(app_identity, delivery_id)` with exact stored bytes.
- Repeated valid requests for the same scoped identity, including across the
  configured previous key generation, return `duplicate` and leave a single
  intent row with exact stored bytes.
- `application/x-www-form-urlencoded` raw bytes are preserved identically across
  HTTP parsing and outbox reopen.

## Limitations

- The route is test-only and listens on local loopback HTTP. It does not prove
  production route registration, TLS termination, or reverse-proxy body
  forwarding.
- The harness does not attach `registerWebhookIngress` rate limiting, admission
  queues, request deadlines, or concurrency bounds.
- Persistence uses a temporary `node:sqlite` `LocalReconcilerOutbox`, not the
  production PostgreSQL/queue adapter, restart recovery across processes, or
  multi-host coordination.
- Keys and app identity are synthetic. Live GitHub App registration, vault
  credential wiring, and end-to-end GitHub webhook/Project v2 transport remain
  open external prerequisites.
- No automated intent drain, replay, or dead-letter redrive is implemented or
  exercised.
