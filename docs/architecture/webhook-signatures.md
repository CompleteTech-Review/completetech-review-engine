# Webhook signature verification

<!-- ctr-key: CTR-E04-F01-T02 -->

GitHub App deliveries to `POST /github/webhooks/review` and `POST /github/webhooks/planner`
are verified against the `X-Hub-Signature-256` header before the request can reach the
handler. The verifier lives in `apps/api/src/webhook-signature.ts`; the route wiring is in
`apps/api/src/webhook-ingress.ts`. Admission and body bounds are documented in
[webhook-ingress.md](webhook-ingress.md), including the configured local-reference
wait queue and absolute deadline.

Signature verification alone does not accept a delivery. Without an explicitly
configured durable adapter, a valid delivery still answers `503`. The
[durable ingress contract](durable-webhook-ingress.md) connects verified bytes to
trusted app/installation mapping, committed inbox/outbox state and confirmed SQS
acceptance before `202`. AWS activation and production capacity qualification
remain unavailable; the supported local reference exercises this source contract.

## Algorithm

- Header: `X-Hub-Signature-256`. Its value must be exactly `sha256=` followed by 64
  lowercase hexadecimal characters. Uppercase, a bare digest, surrounding whitespace, a
  different prefix or any other length is malformed.
- Digest: HMAC-SHA-256 over the exact bytes of the request body, keyed with the app's
  secret (its UTF-8 bytes), computed with `node:crypto`. The body is never decoded,
  parsed or re-serialized before verification, so invalid UTF-8, a byte order mark, CRLF
  line endings and form-urlencoded bodies are checked as received.
- Comparison: `crypto.timingSafeEqual` over the two 32-byte digests.
- No SHA-1. `X-Hub-Signature` (HMAC-SHA-1) is not read and is never a fallback. GitHub
  documents it as legacy only.
- Repeated headers: Node joins a repeated `X-Hub-Signature-256` with `, `. The joined value
  is malformed, so a duplicate is rejected even when one of its copies is valid.

Reference: [Validating webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries).
The documented example (secret `It's a Secret to Everybody`, payload `Hello, World!`)
produces `sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17`.
RFC 4231 test case 2 is also checked through the same primitive.

## Secrets and configuration

Each app has a current secret and an optional previous secret. Both are validated by
`@ctr/config`: at least 16 characters, used byte-for-byte, never trimmed, and redacted by
`redactConfig`. Blank values count as unset.

| Variable                                 | App     | Purpose                                                              |
| ---------------------------------------- | ------- | -------------------------------------------------------------------- |
| `GITHUB_WEBHOOK_SECRET`                  | review  | Current review secret. Without it, the review route answers `503`.   |
| `GITHUB_WEBHOOK_SECRET_PREVIOUS`         | review  | Retiring review secret, accepted only while the current one is set.  |
| `GITHUB_PLANNER_WEBHOOK_SECRET`          | planner | Current planner secret. Without it, the planner route answers `503`. |
| `GITHUB_PLANNER_WEBHOOK_SECRET_PREVIOUS` | planner | Retiring planner secret, accepted only while the current one is set. |

Rules:

- A previous secret without its current secret fails configuration at process start. The
  error names the variable and never its value.
- The planner never falls back to the review secrets, and the review never falls back to
  the planner secrets. An app with no current secret is unavailable even when the other
  app is configured.
- Every configured key for the app is checked on every request. No check stops early, so
  the work and the number of comparisons do not reveal which key matched.

## Responses

The rate limit runs first, before admission and before the body is read. Admission (`404`,
`405`, `415`, `413` and `400`) is unchanged. The signature check runs after the body is read
within its ceiling.

| Condition                                                               | Response                                                               |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| Client over its rate limit for this app (checked before the body)       | `429` `rate_limited`, `Too many webhook requests`, `Connection: close` |
| Admission capacity or per-peer limit reached                            | `503` `webhook_overloaded`, `Connection: close`                        |
| App has no current secret (whatever the signature)                      | `503` `webhook_unavailable`                                            |
| Signature missing, malformed, duplicated, or matching no configured key | `401` `invalid_signature`, `Webhook signature is missing or invalid`   |
| Signature matches the current or previous secret                        | `503` without durable adapter; otherwise durable acceptance outcome    |

The durable adapter returns fixed `400` for malformed delivery metadata, `409` for immutable content conflicts, `503` for unavailable/unmapped/control events, or `202` only after matching committed queued state.

The `401` body is fixed. It echoes neither the header, the digest, the body nor a secret.
The `429`, `503` `webhook_overloaded`, and pre-parsing admission hook rejections close the
connection before body buffering; see [body bounds](webhook-ingress.md#body-bounds).
Body-parser errors can also close the connection after partial body reads. After the full body
is read, `401` and `503` `webhook_unavailable` keep the connection open.

## Rate limit

Each app's POST route is limited before the body is read, admitted, or hashed.
The following values are the unconfigured defaults; the explicit local reference
uses 1,200 requests/minute per app/client and the
[documented bounded wait/deadline profile](durable-webhook-ingress.md#local-reference-operation):

- Limit: 60 POSTs per app per client per 60 seconds (`WEBHOOK_RATE_LIMIT` in
  `apps/api/src/webhook-ingress.ts`). The two apps have separate budgets, so a flood against
  one does not spend the other's.
- Client: the request address as Fastify derives it. With `TRUST_PROXY=false` that is the
  socket address. With `TRUST_PROXY=true` it is the leftmost `X-Forwarded-For` value, which a
  client can set unless the edge proxy overwrites that header. Enable `TRUST_PROXY` only
  behind a proxy that does so. IPv6 addresses are grouped by /64, and IPv4-mapped addresses
  fold to IPv4, using `@fastify/rate-limit`'s `normalizeIP`.
- Memory: at most 10,000 clients are held, least recently used first. An evicted client
  starts again from zero. This is a bound, not a guarantee against a large address pool.
- Scope: this state is per process. A second process has its own budget, and a distributed
  flood is not limited here. The separate [body bounds](webhook-ingress.md#body-bounds)
  provide eight process slots; unconfigured transport has a 30-second deadline and
  four peer slots, while the local reference has eight peer slots, finite waiting and
  a 9.5-second absolute deadline. These settings do not waive rate limits or establish production
  capacity. Admission and workload sizing remain part of
  [#292](https://github.com/CompleteTech-Review/completetech-review-engine/issues/292).
- Dependency: `@fastify/rate-limit` `^11.2.2`. Versions below 11.2.0 are affected by
  advisory GHSA-grpc-p53c-r64v (IPv6 key bypass), so the range excludes them.
- Shared senders: GitHub sends deliveries from its published `hooks` address ranges
  ([GitHub Meta API](https://docs.github.com/en/rest/meta/meta#get-github-meta-information)).
  Deliveries for different installations, and redeliveries, come from those same shared
  addresses, so the bucket is not a per-installation allowance. The 60-a-minute limit per
  address therefore caps legitimate throughput per GitHub sender address per app. A `429` to
  GitHub is a delivery that is not accepted. GitHub documents that failed deliveries are not
  automatically redelivered
  ([handling failed webhook deliveries](https://docs.github.com/en/webhooks/using-webhooks/handling-failed-webhook-deliveries)),
  so this limit must not be relied on to preserve deliveries.
- Production precondition: before AWS activation under
  [#292](https://github.com/CompleteTech-Review/completetech-review-engine/issues/292),
  the limit and its key must be sized against an
  explicit expected-peak model that includes shared GitHub senders and the 10x-peak scenario,
  with a load test. Recorded on #292 at
  [issuecomment-6757297198](https://github.com/CompleteTech-Review/completetech-review-engine/issues/292#issuecomment-6757297198).
  The synthetic local reference documents its separate engineering workload and
  measured qualification. Neither those settings nor the default limit establish
  production demand, capacity or an exemption/allowlist policy.

## Rotation

1. Set `GITHUB_WEBHOOK_SECRET_PREVIOUS` to the value the app is about to retire, and set
   `GITHUB_WEBHOOK_SECRET` to the new value. Restart the API.
2. Change the GitHub App's webhook secret to the new value. Deliveries signed with either
   secret are accepted during this window.
3. Once deliveries signed with the new secret are confirmed, unset
   `GITHUB_WEBHOOK_SECRET_PREVIOUS` and restart. Deliveries signed with the old secret now
   answer `401`.

Planner rotation uses the `GITHUB_PLANNER_WEBHOOK_SECRET` pair in the same way. The two
apps are independent: rotating one does not change how the other verifies.

## Logging

- A rejected signature is logged as `webhook signature rejected` with the status code.
  Neither the header value nor the body is logged.
- The configured redaction list still censors `X-Hub-Signature-256` and `X-Hub-Signature`
  in any log record that carries headers (see `apps/api/test/logger-redaction.test.ts`).
- Secret values never appear in configuration errors or in `redactConfig` output.

## Signature and acceptance boundaries

Signature verification supplies authentication of exact bytes; it does not grant a
tenant or acknowledge delivery. The configured durable handler connects those bytes
to trusted installation routing, tenant-scoped retention and confirmed queue
acceptance. The unconfigured handler remains unavailable. Neither signature
verification nor ingress transport acceptance calls a model provider or completes
a review. See the [durable contract](durable-webhook-ingress.md).

## Verification

- `apps/api/test/webhook-signature.test.ts` (verifier unit tests): the GitHub documented
  vector and RFC 4231 case 2; accepted and rejected header formats; SHA-1 rejected;
  one-bit digest change; tampering, re-serialization, invalid UTF-8, BOM and CRLF bytes;
  empty and form-urlencoded bodies; key position, unknown keys, empty key list; and a spy on
  `timingSafeEqual` asserting one comparison per configured key for every outcome.
- `apps/api/test/webhook-signature-ingress.test.ts` (routes, `buildApp` with parsed
  configuration): valid current and previous signatures on both routes; wrong, missing,
  malformed, SHA-1, tampered and duplicated signatures; exact bytes; planner and review
  isolation, including unconfigured apps that must not fall back; rotation removal and
  replacement; unconfigured routes; and trace-level logs without body, header or secret.
- `packages/config/test/webhook-secrets.test.ts`: accepted pairs, byte-exact values, no
  planner fallback, blank handling, previous-requires-current, min length without echo,
  and redaction.
- `apps/api/test/webhook-rate-limit.test.ts`: the shipped defaults; 60 allowed and the 61st
  refused with a fixed body and `Connection: close`; reset after the window; a bad content type
  refused by the limit first; app and client isolation (IPv4, IPv6 /64, IPv4-mapped folding);
  `X-Forwarded-For` ignored without proxy trust and honored with it; least-recently-used
  eviction at the state bound; and a loopback probe that sends headers only. A limited client
  gets its `429` with no body bytes sent, while an allowed client waits, so the limit provably
  runs before the body is read or hashed.
- `apps/api/test/webhook-signature-ingress.test.ts` also covers the bare registration with only
  a previous secret, which must stay `503` without relying on `parseConfig`.
- Mutation checks, each of which fails the intended assertion: `===` in place of
  `timingSafeEqual`; stopping at the first matching key; bare, uppercase, whitespace and
  prefix-case variants accepted; malformed headers passing; first copy of a duplicate taken;
  previous key ignored; planner fallback to review; unconfigured route answering `401`;
  verification skipped; header logged; body re-serialized; previous without current accepted;
  previous secret not redacted or without a minimum length; planner previous not wired; the
  header echoed in the `401` body; a bare previous-only registration accepted; and for the
  limiter: disabled, placed after admission, placed after the body read, IPv6 not normalized,
  app left out of the key, `429` mapped to `400`, IP echoed in the `429`, off-by-one limit, the
  state bound ignored, the window ignored, `Connection: close` dropped, and proxy trust ignored.

## Risks and rollback

- Risk: a wrongly configured secret makes deliveries fail with `401`, and those deliveries
  are not persisted. The rotation window above keeps both secrets valid while the change is
  made, so a mismatch can be corrected without a gap.
- Risk: verification is synchronous on the event loop. Each admitted body is HMAC'd once per
  configured key, so two during rotation. Measured on Node 24.18.0 on the author's host, one
  25 MB HMAC takes about 11 ms (median of 10 runs); a separate reviewer host measured about
  26.6 ms. At the per-client limit of 60 POSTs a minute per app, a single client sending
  maximum-size bodies with two keys costs about 1.3 s of event-loop time per minute per app,
  which is roughly 2% of one core. Many clients add up linearly, and the limit does not cap
  that total.
- Risk: the 25 MB body ceiling is still buffered before verification, and the rate limit runs
  before buffering but does not shrink it. Clients that stay under the limit can still send
  maximum-size bodies. The [body bounds](webhook-ingress.md#body-bounds) set eight
  process slots; unconfigured transport has a 30-second deadline and four peer slots.
  The local reference has eight peer slots, finite waiting and a 9.5-second absolute
  deadline. Parser copies and other memory add overhead. These defaults do not prove production capacity or
  bound aggregate traffic across processes. The configured local reference supplies
  persistence, enqueue and committed `202`, while production admission/load sizing
  and AWS activation remain work under
  [#292](https://github.com/CompleteTech-Review/completetech-review-engine/issues/292).
- Risk: the rate limit is per process and per client address. Behind a proxy with
  `TRUST_PROXY=true`, a client that controls `X-Forwarded-For` can choose its own bucket, so
  the proxy must overwrite that header. A distributed source is not limited.
- Risk: because GitHub's shared sender addresses carry all deliveries for every installation
  and every redelivery, the per-address limit can refuse legitimate GitHub traffic with `429`.
  A refused delivery is not accepted and not redelivered automatically. Sizing the limit or
  its key against expected peak, including shared senders and 10x-peak load, is a
  precondition for #292's success path. The current values are not a capacity claim.
- Rollback: revert `apps/api/src/webhook-signature.ts`, the verification hook and the
  rate limiter in `apps/api/src/webhook-ingress.ts`, the secret wiring in `apps/api/src/app.ts`,
  the configuration keys in `packages/config/src/index.ts`, and the `@fastify/rate-limit`
  dependency in `apps/api/package.json` and `pnpm-lock.yaml`. When durable ingress is
  configured, disable acceptance first and preserve committed inbox/outbox rows and
  SQS references. Schema downgrade requires the reviewed drain/export and retained-work
  safeguards in the [durable contract](durable-webhook-ingress.md#qualification-and-limitations).
