# Vertex Anthropic probe interruption replay

[`packages/provider-runtime/test/vertex-probe-interruption.test.ts`](../../packages/provider-runtime/test/vertex-probe-interruption.test.ts)
exercises `VertexAnthropicProviderAdapter` through
`probeProviderCapabilitiesWithCompletion` using stubbed `fetch` and controlled
`ReadableStream` responses. No external network requests are made.

## What the local replay proves

- **Successful control and region pinning.** A full synthetic probe calls
  `authorize` twice (the two negative checks do not reach admission or transport)
  and sends exactly two requests pinned to the configured region and project:
  `rawPredict` for structured invocation and `streamRawPredict` for streaming.
  Both requests set `redirect: 'error'`, send the synthetic bearer token, include
  `anthropic_version: 'vertex-2023-10-16'`, and omit `model` from the JSON body.
  The resulting receipt reports `provider: 'vertex-anthropic'`,
  `evidence: 'adapter-invocation'`, and `notExercised` entries including
  `terms_eligibility` and `retention`.
- **Cancellation while waiting for invocation data.** Aborting while the
  `rawPredict` response body is stalled before its first chunk rejects with
  `ProviderError { provider: 'vertex-anthropic', kind: 'cancelled' }`, produces
  no success receipt, triggers `cancel()` on the response stream, and sends no
  follow-up streaming request. The `completion` promise remains pending until
  the owned stream cleanup promise resolves.
- **Cancellation after a partial streaming event.** After a successful
  `rawPredict` response and a partial `streamRawPredict` SSE prefix
  (`message_start` plus a `content_block_start` text delta), aborting rejects
  with `ProviderError { provider: 'vertex-anthropic', kind: 'cancelled' }`,
  produces no success receipt, and triggers `cancel()` on the stream. The
  `completion` promise waits for the owned stream cleanup to drain before
  settling.
- **Route identity preservation.** Attempted relabeling of `adapter.provider`
  via `Reflect.set` fails to mutate the property descriptor, and cancellation
  errors still carry `provider: 'vertex-anthropic'` while keeping the request
  pinned to the configured regional endpoint.

## What remains unverified and open

- This replay uses synthetic `fetch` responses and a synthetic access token; it
  does not contact Google Cloud Vertex AI, exercise real TLS/DNS/socket teardown,
  or validate real credentials.
- [ADR 0012](../adr/0012-provider-source-activation-boundary.md) activation
  restrictions remain in force. Passing local replay tests does not activate the
  Vertex Anthropic route in production or authorize live calls.
- Provider terms approval, region and retention terms documentation, and live
  conformance verification remain open for the owner (`CTR-E06-F08-T01` /
  `CTR-E06-F08-T02`, `#769` / `#770`).
