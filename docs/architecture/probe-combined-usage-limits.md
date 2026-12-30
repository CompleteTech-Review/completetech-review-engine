# Provider probe combined usage limits

The offline conformance suite in
[`packages/provider-runtime/test/probe-combined-usage-limits.test.ts`](../../packages/provider-runtime/test/probe-combined-usage-limits.test.ts)
verifies how `probeProviderCapabilities` (and `probeProviderCapabilitiesWithCompletion`)
validates and combines token usage reported by the structured invocation leg and the
completed stream leg.

## Supported probe profile

Passing probes return a `ProviderCapabilityProbe` receipt with:

- `profile`: `'ctr-provider-text-json/v1'`
- `evidence`: `'adapter-invocation'` (transport provenance must be recorded separately;
  this is not a live attestation)
- `checks`: `['invalid_request_rejection', 'pre_cancel_rejection', 'structured_invoke', 'stream_completion']`
- `unsupported`: `['tool_calls']`
- `notExercised`: `['live_error_conditions', 'cache_hit', 'terms_eligibility', 'retention']`
- `usage`: combined `{ inputTokens, outputTokens }` across the structured invocation and
  the completed stream event

Tool calls are explicitly unsupported on this profile and remain outside what a passing
probe proves.

## Per-leg and combined usage rules

Each leg's usage is validated independently with `ProviderUsageSchema` (strict object
with nonnegative integer `inputTokens` and `outputTokens`) plus probe limits:

| Axis           | Per-leg maximum            | Largest combined safe total | Unsafe combined sum reachable?                                     |
| -------------- | -------------------------- | --------------------------- | ------------------------------------------------------------------ |
| `inputTokens`  | `Number.MAX_SAFE_INTEGER`  | `Number.MAX_SAFE_INTEGER`   | Yes (for example `MAX_SAFE_INTEGER + 1` or two `HALF_CEIL` values) |
| `outputTokens` | `64` (`MAX_OUTPUT_TOKENS`) | `128` (`64 + 64`)           | No; per-leg cap prevents exceeding `Number.MAX_SAFE_INTEGER`       |

## What the offline suite verifies

- **Independent leg summation and zero values.** Valid structured invocation usage and
  completed stream usage are summed accurately, including `{ inputTokens: 0, outputTokens: 0 }`
  on both legs.
- **Boundary component values and safe/unsafe totals.**
  - `inputTokens`: accepts `Number.MAX_SAFE_INTEGER` paired with `0` from either leg,
    accepts `Math.floor(MAX_SAFE_INTEGER / 2) + Math.ceil(MAX_SAFE_INTEGER / 2)` as an
    exact safe total, and rejects unsafe sums (`MAX_SAFE_INTEGER + 1`,
    `1 + MAX_SAFE_INTEGER`, `HALF_CEIL + HALF_CEIL`, `MAX_SAFE_INTEGER + MAX_SAFE_INTEGER`)
    with `output_invalid`.
  - `outputTokens`: accepts `64` on each leg (combined total `128`) and rejects `65` on
    either leg with `output_invalid`.
- **Malformed and missing usage rejection.** Missing objects (`undefined`, `null`),
  missing keys, negative numbers, fractional numbers, `NaN`, `Infinity`, numeric strings,
  extra unknown keys (strict schema), values above `Number.MAX_SAFE_INTEGER`, and
  `outputTokens > 64` are rejected with `output_invalid` on either leg.
- **Stream cleanup and isolation.** Failures on the structured invocation leg do not
  start the stream. Failures on the completed stream leg or on the combined safe-integer
  check close the started stream iterator and settle `completion`.
- **No raw model text leakage.** Caught `ProviderError` instances do not include raw
  structured invocation or streamed text sentinels in their message, stack, or serialized
  fields.
- **Subsequent probe independence.** After each failure case, a new probe against the
  same adapter configured with valid usage succeeds and emits the expected receipt.

## Limits

- All runs use a local synthetic `mock` adapter; no provider transport, credential, live
  vendor endpoint, registry write, or activation path is exercised.
- Passing these tests is offline contract evidence only. It does not prove live adapter
  conformance, terms eligibility, data retention, or tool-call support under
  [ADR 0012](../adr/0012-provider-source-activation-boundary.md).
