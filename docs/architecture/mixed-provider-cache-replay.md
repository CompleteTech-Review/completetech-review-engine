# Mixed provider cache observation replay

`packages/provider-runtime/test/mixed-provider-cache-replay.test.ts` decodes
complete local response and stream fixtures through the shipped OpenAI and
Anthropic protocol implementations, then passes only each completed result's
`usage` and optional `cacheUsage` with trusted run and invocation identities to
`reduceRunCacheObservations`. The fixtures represent a synthetic review that
switches providers within one run. No provider adapter, network call, prompt,
telemetry publisher, or routing decision is involved.

The run A fixture has four distinct invocations: two OpenAI results with no
cache details, one Anthropic explicit zero read, and one Anthropic positive read
of 6 tokens plus 2 creation tokens. The summary reports 52 input tokens, 16
output tokens, 6 read tokens, and 2 creation tokens. Input totals include each
Anthropic cache component once as part of protocol `inputTokens`; the separate
cache totals are breakdowns and must not be added again to total input. It
reports one positive read, one zero read, and two unreported reads. Replaying an
identical final observation increments `replayedCount` but leaves invocation,
token, and cache counts unchanged. A reused invocation label in run B is
isolated by reducing each run separately; a differing duplicate within a run
is rejected. Partial and failed streams produce no completed result to submit.

These counts establish what the supplied completed protocol fixtures report and
that reducer replay is idempotent by run and invocation identity. They do not
establish a cache hit-rate denominator, provider cache contracts or live hits,
live routing, or telemetry publication. Those remain open; the cache hit-rate
denominator and production activation require separate decisions and evidence.
