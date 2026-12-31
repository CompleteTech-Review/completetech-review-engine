# TestPilot joint coverage completeness

`assessTestpilotJointCoverage` is an internal, pure, offline step in `@ctr/evidence` that builds on `composeTestpilotReportShards` to identify changed lines for which every observed covering test has incomplete shard evidence.

## Behavior

- Calls `indexChangedLines` once to snapshot `changedFiles`, then delegates validation, binding checks, execution-identity checks, duplicate/conflict handling, aggregate rejection, and LCOV/Cobertura normalization to `composeTestpilotReportShards`.
- Classifies every changed line in each file into exactly one mutually exclusive bucket:
  - `completeCovered`: lines covered by at least one test whose expected shard inventory is complete. Each compact range records `tests` (complete covering `{ testId, executionId }` entries) and `partialTests` (incomplete covering `{ testId, executionId }` entries that also hit the range).
  - `partialOnly`: lines covered only by tests with incomplete shard evidence. Each compact range records `tests` (the partial covering `{ testId, executionId }` entries).
  - `noReportedHit`: changed lines with no reported hit, split into disjoint compact `uncovered` (explicit zero-hit line in at least one reporting test) and `notInstrumented` (not instrumented in any reporting test, or file absent from all tests) ranges.
- Preserves per-test `reported`, `complete`, `uncovered`, and `notInstrumented` ranges from `composeTestpilotReportShards` on every file entry.
- Absent shards are surfaced only as incomplete evidence (`complete: false`, `missing`, and `missingShardIds`). This module never infers that an absent shard failed.
- Adjacent ranges with identical contributor lists are merged into compact inclusive ranges, and output ordering is deterministic across reordered inputs.

## Scope and limits

This module is internal (`packages/evidence/src/testpilot-joint-coverage.ts`) and is not exported from `@ctr/evidence` or wired into the TestPilot pack or runtime. It rejects aggregate coverage reports through `composeTestpilotReportShards`, contains no scoring policy or pass/fail thresholds, and does not run tests, authenticate caller-supplied provenance, verify Git objects, or read live GitHub check runs.
