# Comprehensive run evidence isolation

`comprehensive-run-evidence-isolation.test.ts` exercises two concurrent calls to
the offline `runComprehensiveSmoke` runner using the same
[version 1 template](../examples/workflow-comprehensive-v1.json) (`maxConcurrency: 2`),
identical specialist graph pins (`agent`, `manifestVersion`, `timeoutMs`,
`maxCostMicrousd`), and different `evidence` requirements for the same six
specialists across three batches (`alpha`/`beta`, `delta`/`epsilon`, `gamma`/`zeta`).

Because the workflow document strips `evidence` before computing `contentDigest`,
both runs deliberately share the exact same graph digest and constructed workflow
document. Controlled deferred promises interleave batch execution and settlement
across both runs without timers or external runners. Handlers alternate legacy
`string[]` evidence arrays and measured `{ evidence, costMicrousd }` responses,
and `gamma` throws only in the second run.

Assertions verify that:

- Evidence sufficient for one run does not satisfy the other through shared state
  or handler-side mutation of the passed specialist copy.
- Each run keeps exact sorted and deduplicated `requiredEvidence`, exact
  `missingEvidence`, exact receipt `status`, exact ledger statuses, exact start
  trace, and independent finish eligibility (`replay.prevented` is `[]` for the
  passing run and `['finish']` for the failing run).
- Each run enforces the template's `maxConcurrency: 2` ceiling independently.
- Concurrent results match standalone runs with the same inputs and outcomes.
- Mutating returned receipts from one run (including while the sibling run is
  still in flight) does not affect the sibling run or standalone results.

Run offline with:

```bash
pnpm --filter @ctr/core exec vitest run test/comprehensive-run-evidence-isolation.test.ts --maxWorkers=1
```

## Limits

- This suite covers only the synthetic in-process `runComprehensiveSmoke` fixture;
  it does not exercise durable workers, Temporal scheduling, real provider calls,
  evidence provenance, manifest/policy resolution, timeout enforcement, or live
  corpus acceptance.
- The existing digest convention deliberately excludes required evidence, so
  `contentDigest` alone cannot distinguish two runs with different evidence
  requirements.
- Within a single `absent_result`, `malformed_result`, or `handler_failed`
  receipt, `requiredEvidence` and `missingEvidence` are still produced by the
  existing runner without changing source code; this suite tests cross-run
  sibling independence only.
- Original §14 specification parity and production preset registration remain
  open and require owner decision and durable #443/#792 integration.
