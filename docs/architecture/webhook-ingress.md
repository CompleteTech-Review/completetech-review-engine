# Webhook ingress: bounded raw transport

<!-- ctr-key: CTR-E04-F01-T01 -->

GitHub App deliveries for each app arrive at `POST /github/webhooks/{app}`. This scaffold
owns only the routing and the bounded raw request transport. It does not accept a
delivery. Known app routes answer `503` until signature verification
([CTR-E04-F01-T02](https://github.com/CompleteTech-Review/completetech-review-engine/issues/291))
and durable acceptance
([CTR-E04-F01-T03](https://github.com/CompleteTech-Review/completetech-review-engine/issues/292))
are installed. The code lives in `apps/api/src/webhook-ingress.ts`.

## Routes

| Request                            | Response                                                                   |
| ---------------------------------- | -------------------------------------------------------------------------- |
| `POST /github/webhooks/review`     | `503` `webhook_unavailable` for a valid request. Never a success response. |
| `POST /github/webhooks/planner`    | `503` `webhook_unavailable` for a valid request. Never a success response. |
| `POST /github/webhooks/{other}`    | `404` `not_found`, `Unknown webhook app`. The body is not read.            |
| Any other method on a known app    | `405` with `Allow: POST`. The body is not read.                            |
| Any other method on an unknown app | `404`.                                                                     |

The app identifiers are the fixed values `review` and `planner`. They are matched exactly,
so `Review` and `review2` are unknown.

## Admission

Admission runs in `onRequest`, before Fastify reads the body:

1. Unknown app: `404`.
2. `Content-Encoding` other than absent or `identity`: `415` `unsupported_content_encoding`.
   The signature covers the wire bytes. A decoded body would not be the bytes that were signed,
   so encoded bodies are refused, not decompressed.
3. `Content-Type` media type (parameters ignored, case-insensitive) must be
   `application/json` or `application/x-www-form-urlencoded`. Anything else, including a
   missing header, is `415` `unsupported_media_type`.

## Body bounds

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

## Raw bytes

The two accepted content types use a Fastify parser with `parseAs: 'buffer'`. The body is
kept as the exact bytes received. It is not JSON-parsed, decoded or re-serialized. The
parsers are scoped to the webhook plugin, so the default JSON parser is removed there.
Bodies that are not valid JSON or UTF-8 are not rejected at this layer. Signature
verification in CTR-E04-F01-T02 will consume these bytes.

## Responses and logs

- Error responses use fixed messages. They never echo the request body, a header value
  (including `X-Hub-Signature-256`), or the requested URL.
- Request logs carry Fastify's standard request fields (method, URL, remote address). The
  rejection path logs only the error code and status. Logs never contain a body or a
  signature value. The logger also redacts `X-Hub-Signature` and `X-Hub-Signature-256`.

## Not in this scaffold

- No signature check, no persistence, no queue, no delivery processing, no vendor or GitHub
  call, and no credentials or secrets.
- No injection point for a success handler. A known route cannot report success until
  CTR-E04-F01-T02 and CTR-E04-F01-T03 replace the handler.

## Verification

`apps/api/test/webhook-ingress.test.ts` covers:

- both known apps return `503` and never success; empty bodies return `503`;
- unknown apps return `404`, including when the body is oversized;
- wrong methods return `405` with `Allow`, and a body sent with the wrong method is not read;
- accepted and rejected content types and encodings;
- the exact ceiling and one byte over, with a declared length, by byte count for multi-byte
  bodies, and the pinned ceiling value;
- chunked streams with no `Content-Length` at the exact ceiling and one byte over, over a
  real loopback server;
- malformed, non-JSON and non-UTF-8 bodies are not parsed and get `503`;
- error responses do not echo the body or the signature header.

## Risks and rollback

- Risk: a known route buffers up to 25 MB per request before it answers `503`, so concurrent
  large requests use memory. Mitigation for now is the ceiling. A per-IP concurrency limit or
  an earlier rejection is a follow-up.
- Risk: slow clients are not bounded by time. Node's default request timeout applies.
- Rollback: revert the additive route registration in `apps/api/src/app.ts` and the module
  `webhook-ingress.ts`. No data is persisted and no external system is touched.
