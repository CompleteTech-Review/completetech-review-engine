# TestPilot shard conflict corpus v1

`fixtures/evaluation/testpilot-shard-conflict-corpus-v1/corpus.json` holds
synthetic local LCOV and Cobertura XML fixtures for replaying
`composeTestpilotReportShards` offline without invoking CI. Each case
independently labels its expected shard inventory and either the complete
mapped output (binding, completion state, summary counts, per-test shard
status, missing siblings, and per-file covered, uncovered, and not-instrumented
ranges) or the exact expected rejection category.

Cases cover:

- `identical-retransmission`: duplicate `(testId, shardId)` with identical
  binding, execution, provenance, format, and LCOV bytes; deduplicated into one
  complete shard.
- `coinciding-shard-names-across-tests`: valid pair (`test-alpha` via LCOV and
  `test-beta` via Cobertura XML) sharing `shardId: "shard-0"`; both are accepted
  and overlapping lines are attributed to both tests while counted once in
  `summary.coveredLines`.
- `missing-sibling-shard`: incomplete inventory where `shard-1` is absent;
  reported as `complete: false` with received Cobertura coverage preserved and
  counted separately as unavailable.
- `conflict-different-bytes-inflating-union`: same shard identity reused with
  conflicting LCOV bytes that mark lines 3-5 covered instead of uncovered,
  which would inflate the line union from 2 to 5 lines if accepted; rejected as
  `TestpilotShardConflictError` (`invalid_input`).
- `conflict-different-execution`: same shard identity submitted with a
  different `executionId`; rejected as `TestpilotShardProvenanceMismatchError`
  (`invalid_input`).
- `conflict-different-provenance`: same shard identity reused with a different
  Cobertura `toolVersion`; rejected as `TestpilotShardConflictError`
  (`invalid_input`).
- `conflict-different-repository-binding`: same shard identity reused with a
  different repository binding; rejected as `TestpilotBindingMismatchError`
  (`invalid_input`).
- `conflict-different-head-binding`: same shard identity reused with a
  different commit head binding; rejected as `TestpilotBindingMismatchError`
  (`invalid_input`).

The Vitest replay runs every case in both forward and reversed input orders
(`changedFiles`, `expectedInventory`, and `shards`). It asserts exact rejection
error classes and codes for all 5 conflict cases, and exact full output parity
across both orders for the 3 accepted cases. Only valid complete attributions
(7 line-level `(path, line, testId)` labels across 2 complete cases) enter
precision and recall denominators; the 1 incomplete missing-sibling case is
reported separately as unavailable, and the 5 rejected conflict cases are
verified by exact error category.

On the constructed fixture, 1-to-1 matching yields 7 true positives, 0 false
positives, and 0 misses (precision `1.0`, recall `1.0`), with 1 unavailable case
and 5 rejected cases. Replacing one attribution label with `wrong-test` yields
6 true positives, 1 false positive, and 1 miss (precision and recall `6/7`).

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/testpilot-shard-conflict-corpus.test.ts --maxWorkers=1
```

This corpus exercises only the offline `composeTestpilotReportShards` helper
with synthetic fixtures. It does not invoke CI, set a quality floor, modify
production code, validate live runner attestation, or change package exports.
