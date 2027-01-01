# Delivery redrive request sender

`createDeliveryRedriveSenderInternal` implements the offline REST request side of
`DeliveryRequestSender` inside `@ctr/github-app` without changing package exports,
history settlement, or activation. It sends a single `POST` request to
`https://api.github.com/app/hook/deliveries/{delivery_id}/attempts` using the
repository's App delivery headers (`Accept`, `User-Agent`, `Authorization`, and
`X-GitHub-Api-Version: 2026-03-10`).

The caller must inject both App-specific authorization (`authorize`) and HTTP
`transport`; there is no default `fetch`, environment lookup, or live signing path.
Each call validates `app` (`review` or `planner`), a positive safe-integer
`deliveryId`, and a non-empty whitespace-free local claim `requestId` before calling
`authorize` or `transport`. The local claim ID is kept internal and never sent in the
URL, headers, or body.

Requests use `redirect: 'manual'`, omit any request body, and enforce a bounded wait
(default and maximum `10000` ms) plus optional caller cancellation via `AbortSignal`.
Response bodies are cancelled without being read or logged. Only HTTP `202` returns
`acknowledged`, which confirms submission acceptance only and not the resulting
delivery outcome. Redirects, unexpected statuses, invalid tokens, authorization errors,
transport rejections, cancellations, and timeouts all return `unavailable` without
retrying or emitting secrets or response bodies.

Offline tests cover both Apps, request pinning, claim ID isolation, constructor and
input validation, invalid authorization tokens, redirects and unexpected statuses,
rejected transports, cancellation, and timeouts using synthetic fixtures. History
settlement, durable claim storage, package exports, live GitHub App credentials, and
production activation remain separate open work.
