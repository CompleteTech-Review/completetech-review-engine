# Concurrent probe receipt attribution

`packages/model-registry/test/concurrent-probe-receipts.test.ts` verifies that
`RegistryRuntime` keeps conformance receipts, usage totals, health observations,
and cleanup isolated when two probes for different versions of the same model run
at the same time.

## Fixtures

The test follows the synthetic store and adapter pattern from
`packages/model-registry/test/probe.test.ts`, using only the simulated `mock`
provider and the supported `ctr-provider-text-json/v1` text profile.

- One synthetic tenant, connection (`version: 2`), and model ID with two distinct
  registered versions (`modelVersion: 3` and `modelVersion: 4`) and distinct model
  aliases (`registered-probe-model-v3` and `registered-probe-model-v4`).
- Distinct token usage totals per version:
  - `v3`: invoke `{ inputTokens: 11, outputTokens: 5 }` plus stream
    `{ inputTokens: 7, outputTokens: 3 }` = `{ inputTokens: 18, outputTokens: 8 }`.
  - `v4`: invoke `{ inputTokens: 23, outputTokens: 13 }` plus stream
    `{ inputTokens: 17, outputTokens: 9 }` = `{ inputTokens: 40, outputTokens: 22 }`.
- An in-memory `ModelRegistryStore` keyed by `${modelId}:${modelVersion}` that
  records every `recordProbe` and `recordHealth` write alongside whether that
  version's stream had completed and how many transport requests it had admitted.
- A deferred gate on each adapter's `stream()` iterator after yielding a single
  `text_delta`, allowing the test to hold one stream open while the other probe
  completes, fails, or is cancelled. The iterator records whether `return()` was
  called for cleanup.

## What the tests establish

1. **Overlapping success in both completion orders** (`v3` held / `v4` finishes
   first, and `v4` held / `v3` finishes first): each receipt carries its own
   `receiptId`, model alias, and exact token usage total. Every `recordProbe` and
   `recordHealth` write matches its admitted model reference, `checkedAt`, and
   300-second validity window. The completed probe's `context.authorize` handle
   expires immediately while the held probe can still authorize until it settles.
2. **Malformed structured response on one side** (in both directions): a non-JSON
   structured response rejects with `invocation_failed`, stops before streaming
   (`['invoke']`), records a `failed` probe (`usage: null`) and `unhealthy`
   health write for only the failed reference, and never writes a passing record.
   The surviving overlapping probe stays unaffected and commits its own passing
   receipt and `healthy` observation.
3. **Cancelled operation on one side** (in both directions): aborting one probe
   while both streams are open rejects with `cancelled`, runs stream iterator
   `return()` cleanup, expires its `context.authorize` handle, and writes no
   probe or health record for the cancelled version. The surviving probe completes
   and writes its own receipt and `healthy` observation.

## Scope and limits

- Runtime behavior, activation, and scheduling are unchanged.
- All providers, credentials, and store writes are simulated in memory. These
  tests do not establish live vendor conformance, tool-call support, database
  transaction isolation under PostgreSQL, or terms/retention approval.
