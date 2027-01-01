# TestPilot execution concentration projection

`projectTestpilotExecutionConcentration` is an internal, pure, offline projection in
`@ctr/evidence` built on top of `TestpilotJointCoverageReport` (produced by
`assessTestpilotJointCoverage`). It identifies which complete changed-line coverage
depends on a single `executionId`, even when multiple `testId`s cover the same line.

## Behavior

- Validates and snapshots the report `binding` (`repository` and lowercase 40- or
  64-character `head`), `complete` status, `missing` shard list, summary counts, and
  per-file ranges.
- Rejects conflicting `executionId` values for the same `testId` anywhere in the
  report (`tests`, `file.tests`, `completeCovered[].tests`,
  `completeCovered[].partialTests`, and `partialOnly[].tests`) by throwing
  `TestpilotShardProvenanceMismatchError`.
- Counts distinct complete `executionId`s per `completeCovered` range:
  - When exactly one `executionId` backs a complete range, emits it in
    `singleExecutionRanges` with the sole `executionId` and sorted `testIds`.
  - When two or more distinct `executionId`s back a complete range, emits it in
    `multiExecutionRanges` with sorted `executionIds` and sorted `testIds`.
- Merges adjacent inclusive ranges that share identical attribution into compact
  ranges. Complete ranges whose attribution did not change are merged even if a
  partial test began or ended at an intermediate line.
- Keeps `partialOnlyRanges`, `noReportedHit.uncovered`, and
  `noReportedHit.notInstrumented` separate from complete execution support and
  preserves the joint report's `complete` flag and `missing` shards.
- Computes all line counts with range arithmetic (`end - start + 1`) without
  expanding line ranges into per-line collections.
- Returns deterministically sorted (by `path`), deeply frozen objects.

## Bounds

- At most 10,000 files (`EXECUTION_CONCENTRATION_MAX_FILES`).
- At most 100,000 input ranges across all files and buckets
  (`EXECUTION_CONCENTRATION_MAX_RANGES`).
- Safe-integer validation rejects malformed, reversed, zero-indexed, overlapping, or
  overflowing ranges with `NormalizationError('invalid_input')`.

## Scope and limits

This module is static attribution only (`evidenceLevel: 'model_inferred'`,
`staticAttributionOnly: true`, `executionClaimed: false`). It is internal
(`packages/evidence/src/testpilot-execution-concentration.ts`) and is not exported
from `packages/evidence/src/index.ts`. It makes no change to check verdicts, does
not execute tests, and does not imply pass/fail outcomes or live GitHub check-run
reads.
