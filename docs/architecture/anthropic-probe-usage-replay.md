# Anthropic probe cache usage replay

The conformance harness in
[`packages/model-registry/test/anthropic-conformance.test.ts`](../../packages/model-registry/test/anthropic-conformance.test.ts)
replays synthetic Anthropic cache usage through the shipped
`createAnthropicRegistryRuntime` composition using its existing in-memory registry
stand-in and stubbed `fetch` transport. Protocol-level component parsing is checked
separately in
[Anthropic cache usage components](./cache-usage-components.md).

## What the replay proves

- **Single counting across operations.** With cache reads and creation tokens on both
  the structured response and the stream, the stored probe receipt records
  `usage.inputTokens` as the sum of uncached input, cache read, and cache creation
  tokens counted once per operation (14 structured + 20 streamed = 34 input tokens;
  3 + 3 = 6 output tokens). Repeated cumulative values across `message_delta` events
  and omitted components in later updates do not double-count or zero out earlier
  values.
- **Explicit zero components.** Reporting `cache_read_input_tokens: 0` and
  `cache_creation_input_tokens: 0` on both operations produces a passing probe record
  whose stored totals equal only the uncached input and output tokens (2 + 3 = 5 input
  tokens; 3 + 3 = 6 output tokens).
- **Decreasing counter rejection.** When a later `message_delta` reports a lower
  `cache_read_input_tokens` than an earlier update (5 down to 4), the probe fails with
  `invocation_failed`, stores a single failed probe record with `usage: null`, and
  leaves the model inadmissible: a subsequent `invoke` rejects with `unhealthy` and
  sends no additional transport request.

## Limits of this proof

- Only the vendor (`fetch`) and the registry store are synthetic; no live Anthropic
  endpoint, commercial API key, or PostgreSQL database is exercised.
- Passing these cases does not constitute live adapter activation or conformance
  approval under [ADR 0012](../adr/0012-provider-source-activation-boundary.md).
- Tool calls, pricing or billing rates, cache metrics, and cache hit rates are out of
  scope and remain unverified by this replay.
