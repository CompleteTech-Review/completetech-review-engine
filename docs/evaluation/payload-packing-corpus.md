# Payload packing evaluation corpus v1

This local synthetic corpus replays `compareLoopQueryPayloadBatches` through its
internal `@ctr/evidence` module. Eight versioned PR cases use literal expected
diagnostics. They cover a two-byte overhead increase that changes an exact fit
into another request, a one-byte payload overflow, an item-count cap, and two
ordered sequences with equal total bytes (20) that pack differently. Request
counts in regression labels are paired with the PR, function identity, and site
identity. The known zero-regression case is `complete`; unknown item sizes are
`inconclusive`.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/payload-packing-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The focused run replayed all eight cases: 6 true positives, 0 false positives,
and 0 misses; precision 1.00 and recall 1.00. The test compares every complete
literal diagnostic, including function/site attribution and before/after counts.
It also moves a correct result to a different PR; that score becomes 5 true
positives, 1 false positive, and 1 miss (precision and recall 5/6).

The access-first baseline corpus is the local precedent for independently
labeled fixtures and exact replay scoring. This evaluation measures arithmetic
projections over supplied sizes and limits, not observed wire traffic, latency,
extraction quality, or real pull request performance. The synthetic corpus does
not establish an owner-set floor or CI regression gate. External corpora and
owner decisions remain open.
