# Offline OpenAI-compatible invoke adapter (partial #333)

<!-- ctr-key: CTR-E06-F09-T01 -->

`packages/provider-runtime/src/compatible-invoke-adapter.ts` wraps the existing
offline OpenAI-compatible Chat Completions codec in an internal
`ProviderAdapter` backed by an injected synthetic byte exchange. It is not
exported from the package entrypoint, is not registered in any provider
registry, and does not perform network I/O.

## Scope and boundary

- **Factory-verified profiles only:** The constructor accepts only plain
  options objects with `profile`, `exchange`, and optional `timeoutMs`
  (100–30,000 ms, default 5,000 ms). It verifies that `profile` is frozen,
  carries the `openai-compatible-text/v1` shape, and belongs to the codec's
  private `WeakSet` by performing a side-effect-free probe encode.
- **Derived capabilities:** `capabilities` is frozen with `streaming: false`
  and `structuredOutput` derived from the profile declaration.
- **Request-specific decoding:** Each `invoke` encodes through
  `encodeOpenAICompatibleRequest`, preserving the per-request model, output
  token budget, and compiled structured-output schema for response decoding.
- **Streaming rejected explicitly:** `stream` immediately throws
  `ProviderError({ provider: 'openai-compatible', kind: 'invalid_request' })`
  without calling the injected exchange.
- **Byte limit before UTF-8 decoding:** The exchange result must be a
  `Uint8Array` with `byteLength <= 1 MiB` (matching the codec limit) before
  fatal UTF-8 decoding via `TextDecoder('utf-8', { fatal: true })`. Oversized
  or malformed byte sequences fail with `output_invalid` without retaining
  transport text.
- **Cancellation and completion tracking:** Execution runs under the shared
  `Operation` deadline/cancellation controller. Pre-cancelled calls fail
  before encoding or calling the exchange. Interrupted or timed-out calls
  forward `operation.signal` and register surviving exchange work with the
  caller's `trackCompletion` callback using a settlement-only promise.
- **Failure normalization:** All thrown values are normalized through
  `normalizeProviderError` and reconstructed with provider
  `'openai-compatible'`, retaining only `kind` and optional valid HTTP
  `statusCode`. Raw transport text, causes, and forged provider names never
  escape.

## Explicit exclusions under ADR 0012

This module contains no URLs, endpoints, credentials, headers, HTTP client,
registry admission, or live transport code. Under
[ADR 0012](../adr/0012-provider-source-activation-boundary.md), passing offline
tests against a synthetic byte exchange does not establish live endpoint
conformance, capability probing, terms eligibility, retention approval, or
production activation for #333 or its prerequisites.
