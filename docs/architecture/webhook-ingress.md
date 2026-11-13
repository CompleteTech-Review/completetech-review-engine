# Webhook ingress: bounded raw transport

<!-- ctr-key: CTR-E04-F01-T01 -->

GitHub App deliveries for each app arrive at `POST /github/webhooks/{app}`. This layer owns
the routing, the bounded raw request transport, and the `X-Hub-Signature-256` check. The check
is described in [webhook-signatures.md](webhook-signatures.md) (CTR-E04-F01-T02, issue
[#291](https://github.com/CompleteTech-Review/completetech-review-engine/issues/291)).
Without a configured durable adapter, a valid signature still answers `503`. The
[durable ingress contract](durable-webhook-ingress.md) describes the opt-in synthetic
local reference: verified bytes commit to the tenant inbox/outbox, a real SQS send
is confirmed, and matching queued state commits before `202`. That is transport
acceptance, not review completion or AWS deployment qualification. The code lives in `apps/api/src/webhook-ingress.ts` and
`apps/api/src/webhook-signature.ts`.

## Routes

The table describes the unconfigured transport defaults. With the durable adapter,
a valid signature reaches its fixed acceptance outcomes (`400`, `409`, `503` or
committed `202`); all routing and signature rejections still apply.

| Request                                                               | Response                                                                                                                                                                                |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POST /github/webhooks/{review,planner}` from a client over its limit | `429` `rate_limited`, answered before the body is read. Limit: 60 a minute per app and client.                                                                                          |
| `POST /github/webhooks/{review,planner}` when admission is full       | `503` `webhook_overloaded`, answered before the body is read.                                                                                                                           |
| `POST /github/webhooks/review`                                        | `503` `webhook_unavailable` with no current review secret, or with a valid signature. `401` `invalid_signature` for a missing, malformed or wrong signature. Never a success response.  |
| `POST /github/webhooks/planner`                                       | `503` `webhook_unavailable` with no current planner secret, or with a valid signature. `401` `invalid_signature` for a missing, malformed or wrong signature. Never a success response. |
| `POST` on any other path under `/github/webhooks/`                    | `404` `not_found`, `Unknown webhook app`. The body is not read.                                                                                                                         |
| Any method other than `POST` on a known app                           | `405` with `Allow: POST`. The body is not read.                                                                                                                                         |
| Any method on an unknown or near-miss path under `/github/webhooks/`  | `404` `not_found`, `Unknown webhook app`. The body is not read.                                                                                                                         |

The `404`, `405`, `415` and `429` rejections, and the `413` limit, send `Connection: close`,
because the body is left unread. The `503` `webhook_overloaded` response is also sent
before the body is read and closes the connection. The `401` and `503`
`webhook_unavailable` responses are sent after the body is read and keep the connection open.

The app identifiers are the fixed values `review` and `planner`. They are matched exactly
against the raw path segment, with no query string. `Review`, `review2`, `%72eview`,
`review/` and `review;x` are all unknown. A query string on a known POST is ignored
for routing.

Origin-form and HTTP(S) absolute-form targets are supported. The static prefix is
percent-decoded once as by the router; the app segment must remain literal. Dot segments,
encoded slashes, extra segments, and double-encoded app names do not become trusted apps.
Malformed router encodings receive a fixed 400 without reflecting the target. The POST
route independently checks its parsed app before reading a body.

Method handling does not depend on a route list. A root guard covers every method Node
accepts, including TRACE, SEARCH and PROPFIND, which Fastify has no route for. For targets
whose router-decoded path starts with `/github/webhooks/`, responses do not echo the URL or
query string. Other near misses use the existing app-wide routing and body parsing behavior.

## Admission

Admission runs in `onRequest` on the POST route, before Fastify reads the body. The root guard has already rejected unknown apps by then:

1. `Content-Encoding` other than absent or `identity`: `415` `unsupported_content_encoding`.
   The signature covers the wire bytes. A decoded body would not be the bytes that were signed,
   so encoded bodies are refused, not decompressed.
2. `Content-Type` media type (parameters ignored, case-insensitive) must be
   `application/json` or `application/x-www-form-urlencoded`. Anything else, including a
   missing header, is `415` `unsupported_media_type`.

## Body bounds

- After the existing rate limiter, a route admission slot is held until the response finishes
  or the connection closes, and any acceptance adapter must also settle before its
  body/work allowance is released. Cancellation-ignoring adapters therefore retain
  their allowance after socket closure. Each process admits at most eight requests;
  the unconfigured default admits at most four from a normalized socket peer (IPv6 /64). The socket peer is used even behind a trusted
  proxy: forwarded addresses are not a trustworthy fairness identity. An edge therefore
  shares one peer allowance. An overloaded request receives 503 and closes its connection.
- In the unconfigured transport, a 30-second deadline starts at admission, after
  headers and the rate limiter.
  Expiry destroys the connection, and shutdown closes active admitted connections. This
  bounds an admitted body stream, not slow clients that have not completed headers. It is
  an event-loop timer, not a CPU preemption guarantee. The eight slots bound raw body data
  to 200 MB at the per-body ceiling; parser copies and other process memory add overhead.
- The opt-in local reference uses eight shared-peer slots, a finite header-only wait
  queue (64 global/per-peer, four-second wait), and one monotonic 9.5-second deadline
  spanning wait, body read, signature and acceptance. The handler checks that
  deadline again before `202`. Rate limiting precedes waiting; unread bodies cannot
  be promoted after wait expiry, disconnect or shutdown. See the
  [configured settings and qualification limits](durable-webhook-ingress.md#local-reference-operation).
- With the pinned Node 24.22.3 and Fastify 5.12.8 defaults, the server has request timeout
  0, connection timeout 0, headers timeout 60 seconds, keep-alive timeout 72 seconds,
  and a 30-second connections checking interval. Pre-header and idle keep-alive handling
  therefore uses those server defaults, not the route deadline; unrelated routes have no
  deadline from this protection. Timeout checks are not precise wall-clock guarantees.
- Under the unconfigured defaults, behind an edge that streams rather than buffers
  bodies, one slow client can occupy all four slots shared by that edge for the deadline and reacquire them. Two direct peers can
  occupy all eight slots. Before production activation, use suitable edge buffering and timeouts
  and size the whole path against the F7 workload; these defaults are not deployment proof.
- These are per-process engineering defaults, not measured production capacity. Slow valid
  deliveries and senders sharing a proxy or GitHub address can be rejected. Before
  production activation, F7 requires sizing against an expected-peak and shared-sender workload; a
  failed delivery must not be assumed to be automatically retried.
- Ceiling: **25,000,000 bytes**, enforced by `MAX_WEBHOOK_PAYLOAD_BYTES`. This is an explicit
  engineering cap, informed by GitHub's documented 25 MB webhook payload cap. It is not a copy
  of that limit.
- The ceiling is inclusive: exactly 25,000,000 bytes is accepted; 25,000,001 bytes is `413`
  `payload_too_large`.
- A declared `Content-Length` over the ceiling is refused before any body byte is read.
- With no `Content-Length` (chunked or streamed), the byte count is enforced as the body
  arrives. Counting is in bytes, not characters, so multi-byte UTF-8 bodies are bounded by
  their encoded size.
- A `413` response closes the connection.
- A body shorter than its declared `Content-Length` is `400` `bad_request`. A client that
  closes before finishing its body gets Node's default `400`, which carries no request data.

## Raw bytes

The two accepted content types use a Fastify parser with `parseAs: 'buffer'`. The body is
kept as the exact bytes received. It is not JSON-parsed, decoded or re-serialized. The
parsers are scoped to the webhook plugin, so the default JSON parser is removed there.
Bodies that are not valid JSON or UTF-8 are not rejected at this layer. The signature check
verifies these same bytes, unchanged, in `preHandler`; see
[webhook-signatures.md](webhook-signatures.md).

## Responses and logs

- Webhook-scoped error responses use fixed messages. They do not echo the request body, a header value
  (including `X-Hub-Signature-256`), a digest, a secret, or the requested URL. The `401` body is
  the fixed `invalid_signature` message.
- Request logs carry Fastify's standard request fields (method, URL, remote address). Fastify's
  request serializer records no headers, so no header value is logged. The rejection path
  logs only the error code and status. The configured request serializer removes the
  query string before logging every request URL. Not-found responses also omit queries,
  including outside the webhook prefix. No body or signature value appears in any log line.
- The logger redacts `Authorization`, `Cookie`, `X-Hub-Signature-256` and `X-Hub-Signature` in
  any log record that carries them. Fastify's default request serializer records no headers,
  so request logs do not reach that list today. It is defense in depth. The regression test in
  `apps/api/test/logger-redaction.test.ts` exercises it through a child of the configured
  logger with a header-preserving serializer, and fails if the list is removed.
- Parser-level client errors log only a fixed classification, never the error or raw packet.
- Capacity and peer rejections and deadline and shutdown cancellations log the fixed
  `webhook request bounded` category with a fixed `reason`. Each event emits a warning;
  operators should account for potentially high log volume under attack.
- `buildApp` accepts an optional `logStream` sink. It only receives log lines.

## Signature gate

Signature verification runs in `preHandler`, after the body is read within its ceiling.
A missing, malformed, duplicated or wrong `X-Hub-Signature-256` answers `401`. A route with no
current secret answers `503`. The rules, secrets, rotation, and tests are in
[webhook-signatures.md](webhook-signatures.md).

## Transport and durable acceptance

The unconfigured transport performs no persistence or queue call and returns `503`
after a valid signature. The configured adapter performs the tenant-scoped durable
acceptance and real SQS send described above. Neither path completes a review or
calls a model provider. Installation lifecycle bootstrap and production activation
remain open under #281, #292 and #895.

## Verification

Signature checks are covered in [webhook-signatures.md](webhook-signatures.md#verification).
`apps/api/test/webhook-ingress.test.ts` covers:

- without a durable adapter, both known apps return `503` and never success; empty bodies and query strings on a known POST return `503`;
- unknown apps and near-miss paths under the decoded webhook prefix return `404`, including when the body is oversized;
- every non-POST method on a known app returns `405` with `Allow`, and a body sent with the wrong method is not read;
- TRACE, SEARCH and PROPFIND over loopback return a fixed `405` or `404` with no URL echo;
- accepted and rejected content types and encodings;
- the exact ceiling and one byte over, with a declared length, by byte count for multi-byte
  bodies, and the pinned ceiling value;
- chunked streams with no `Content-Length` at the exact ceiling and one byte over, over a
  real loopback server;
- exact bytes: invalid UTF-8, a BOM, CRLF, a form-urlencoded body, and exactly the ceiling
  reach the handler byte-for-byte (test-only capture of `request.body`);
- a body shorter than its declared length gets `400`, and a premature client close gets
  a `400` that echoes nothing;
- an application error gets a fixed `500` with no detail;
- at trace level, captured ordinary rejection, mapped 400, synthetic 500, transport, and unavailable outcomes contain no body or signature marker;
- malformed chunk, conflicting framing and oversized header parser errors log only a safe classification;
- the configured redaction censors authorization, cookie and both signature headers, in
  `apps/api/test/logger-redaction.test.ts`.

Mutation checks: re-encoding the body, removing the root guard, logging the body from the
503 handler, logging a signature header on the 415 path, and removing the redaction list each
fail the matching test.

## Risks and rollback

- Risk: buffering remains memory intensive, and the per-process bounds do not limit aggregate
  traffic across replicas or connections that have not completed headers. The existing
  60/minute per-app sender limit can also refuse legitimate shared-sender traffic; see
  [webhook-signatures.md](webhook-signatures.md#rate-limit).
- Rollback of these bounds: revert the request-bounds code and its tests. This restores the
  prior unbounded request lifetime and concurrency, while leaving signature and rate gates.
- Rollback: revert the signature gate and its wiring (`apps/api/src/webhook-signature.ts`, the
  `preHandler` in `webhook-ingress.ts`, the secret mapping in `apps/api/src/app.ts`, and the
  secret keys in `packages/config/src/index.ts`), the rate limiter in `webhook-ingress.ts`, and
  the `@fastify/rate-limit` dependency in `apps/api/package.json` and `pnpm-lock.yaml`, along
  with the additive route registration in `apps/api/src/app.ts` and the module
  `webhook-ingress.ts`. For configured durable ingress, first disable acceptance and
  preserve committed inbox/outbox rows and queued references. Do not drop retained
  data or assume rolling back HTTP code retracts SQS messages. Follow the
  [durable rollback contract](durable-webhook-ingress.md#qualification-and-limitations);
  schema downgrade refuses retained work and requires reviewed drain/export.
