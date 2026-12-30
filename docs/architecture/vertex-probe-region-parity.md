# Vertex Anthropic concurrent regional probe parity

The test suite in
[`packages/provider-runtime/test/vertex-probe-region-parity.test.ts`](../../packages/provider-runtime/test/vertex-probe-region-parity.test.ts)
runs `probeProviderCapabilitiesWithCompletion` concurrently against two locally
simulated Vertex Anthropic regional routes (`us-east5` with `claude-sonnet-4-6` and
`europe-west1` with `claude-opus-4-6`). It uses `VertexAnthropicProviderAdapter`
with synthetic projects, tokens, and `authorize` callbacks, plus stubbed `fetch`
responses.

## What this suite verifies

- **Interleaved concurrent probes.** Both routes dispatch their structured
  `rawPredict` requests before either returns. The `europe-west1` invocation
  resolves first and begins streaming (`streamRawPredict`) while `us-east5` is
  still awaiting its invocation response; `us-east5` then completes its stream
  while `europe-west1` is still open. Each route earns a passing
  `ctr-provider-text-json/v1` receipt with its own `model`, `provider:
'vertex-anthropic'`, `evidence: 'adapter-invocation'`, checked operations,
  `unsupported: ['tool_calls']`, `notExercised` list, and exact independent
  usage totals (including cache read and cache creation tokens).
- **Region-specific request pinning.** Each route sends only two requests (one
  structured `rawPredict` and one `streamRawPredict`) to its own regional
  `https://<region>-aiplatform.googleapis.com` origin and project path, with
  `redirect: 'error'`, its own `Bearer` token, `anthropic_version:
'vertex-2023-10-16'`, and no `model` field in the JSON body.
- **Single-route corruption isolation.** Corrupting the final stream output usage
  (above the probe's `MAX_OUTPUT_TOKENS` limit of 64), decreasing
  `cache_read_input_tokens`, or omitting `message_stop` on only the
  `europe-west1` route rejects that route with `output_invalid` while the intact
  `us-east5` route still earns a passing receipt.
- **Cleanup settlement and negative checks.** Probe `completion` promises wait
  for stream cancellation cleanup when invoked and settle for both intact and
  failed routes. The negative probe checks (`invalid_request` and pre-cancelled
  signal) never call `authorize` or `fetch`, and unsupported models or
  pre-aborted probes reject before dispatch.

## Limits of this proof

- All transport responses, tokens, projects, and admission callbacks are
  synthetic and local; no live Google Vertex AI endpoint, cloud account, or
  network call is exercised.
- Passing these tests does not establish live conformance, region/retention
  terms acceptance, activation, provider access, or registry mutation. Those
  remain separate decisions and operations under
  [ADR 0012](../adr/0012-provider-source-activation-boundary.md).
- Tool calls remain unsupported on the current provider port, and registry
  persistence of probe receipts is not exercised here.
