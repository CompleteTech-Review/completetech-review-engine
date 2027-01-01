# Provider capability probe fixture parity

[`packages/provider-runtime/test/probe-provider-parity.test.ts`](../../packages/provider-runtime/test/probe-provider-parity.test.ts)
replays the same bounded conformance scenario across the mock adapter and the
existing first-party adapter fixtures using the real probe entry points
(`probeProviderCapabilities` and `probeProviderCapabilitiesWithCompletion`).

All requests stay local:

- **`mock`** (`MockProviderAdapter` from `@ctr/review`): in-memory `respond`
  fixture with no network calls.
- **`anthropic`** (`AnthropicProviderAdapter`): owned `127.0.0.1` loopback HTTP
  server speaking Anthropic Messages API JSON and SSE via test-only `fetch`
  interception.
- **`vertex-anthropic`** (`VertexAnthropicProviderAdapter`): owned `127.0.0.1`
  loopback HTTP server speaking Vertex `rawPredict` and `streamRawPredict` JSON
  and SSE via test-only `fetch` interception.
- **`openai`** (`OpenAIProviderAdapter`): owned `127.0.0.1` loopback HTTP server
  speaking OpenAI Responses API JSON and SSE via test-only `fetch` interception.

## What fixture parity verifies

- **Common receipt fields and totals.** Every passing adapter returns the same
  `profile` (`ctr-provider-text-json/v1`), `evidence` (`adapter-invocation`),
  `checks`, `unsupported` (`['tool_calls']`), `notExercised`, and combined
  `usage` totals (`inputTokens: 6`, `outputTokens: 8` for structured `2/3` plus
  streamed `4/5`).
- **Provider-specific identities.** Each receipt preserves its own `provider`
  (`mock`, `anthropic`, `vertex-anthropic`, `openai`) and `model` identifier.
- **Pre-transport negative checks.** Only the two positive operations reach the
  local transport (`2` recorded requests per passing probe); invalid-request
  and pre-cancelled checks reject beforehand.
- **Completion-aware probe.** `probeProviderCapabilitiesWithCompletion` returns
  the same receipt and drains cleanly across all four adapters.
- **Failure cases never return a passing receipt.** Malformed structured output,
  empty structured completion, empty stream completion, and interrupted
  streaming reject with `ProviderError` across all four adapters (`unavailable`
  for the mock's scripted `streamFailure`, `output_invalid` for truncated SSE
  streams).
- **Zero cache usage where supported.** Both `anthropic` and `vertex-anthropic`
  accept explicit `cache_read_input_tokens: 0` and
  `cache_creation_input_tokens: 0` on structured and streamed responses and
  report only the uncached totals. The `openai` Responses protocol and `mock`
  adapter do not emit Anthropic cache usage fields in this profile.
- **Tool calls remain unsupported.** Every passing receipt records
  `unsupported: ['tool_calls']`. Native `tool_use` (Anthropic / Vertex
  Anthropic) and `function_call` (OpenAI) response payloads fail closed with
  `output_invalid` and never return a passing receipt.

## Fixture parity vs approved live conformance

Passing this local parity suite is **not** approved live conformance:

| Dimension         | Fixture parity (this suite)                                                          | Approved live conformance                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| Transport         | In-memory mock or owned `127.0.0.1` loopback HTTP                                    | Real vendor HTTPS endpoints                                                                                        |
| Credentials       | Synthetic test strings only                                                          | Scoped, approved API credentials                                                                                   |
| Authority & terms | No terms/retention decision implied                                                  | Requires owner authorization under [ADR 0012](../adr/0012-provider-source-activation-boundary.md) and scoped terms |
| Evidence status   | `evidence: 'adapter-invocation'` (offline protocol parity)                           | Persisted registry record with live transport provenance                                                           |
| Unexercised items | `live_error_conditions`, `cache_hit`, `terms_eligibility`, `retention`, `tool_calls` | Live error handling, cache hits, retention, terms, and any future tool-call port                                   |
| Registry mutation | None (calls the pure probe entry point directly)                                     | Atomic receipt + health observation persistence in registry                                                        |

See also [Anthropic probe cache usage replay](./anthropic-probe-usage-replay.md),
[Model probe receipts](./model-probe-receipts.md), and
[Bounded capability probe stream progress](./probe-stream-progress.md).
