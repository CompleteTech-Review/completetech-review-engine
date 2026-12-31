# TestPilot shard coverage confidence

`buildTestpilotShardCoverageConfidence` is an internal, pure, offline helper in `@ctr/evidence` that consumes `composeTestpilotReportShards` to distinguish changed lines covered solely by tests with missing shards from lines also covered by at least one fully reported test.

## Input assumptions

All inputs are forwarded directly to `composeTestpilotReportShards`, which owns validation, binding checks, expected-inventory enforcement, execution-binding checks, duplicate/conflict handling, normalization (LCOV and Cobertura XML), size/work limits, and deterministic sorting. The existing mapper is not modified.

## Behavior

- Every result carries `evidenceLevel: 'model_inferred'`.
- For each changed file in deterministic path order, every covered range's sorted `testIds` are partitioned against per-test completeness from `shardMap.tests` into `completeTestIds` and `incompleteTestIds`.
- Both contributor groups are retained on every range:
  - `complete_test_covered`: at least one contributing test has all expected shards received (`completeTestIds.length > 0`). Incomplete contributors covering the same range remain recorded in `incompleteTestIds`.
  - `incomplete_tests_only`: every contributing test for the range is missing at least one expected shard (`completeTestIds.length === 0`).
- Adjacent covered ranges within the same path are coalesced when `confidence`, `completeTestIds`, and `incompleteTestIds` match exactly.
- Missing shards, uninstrumented lines, and zero-hit lines are never in `file.covered` and never become positive coverage observations.
- Each covered line is counted once per path and overall, reconciling `completeTestCoveredLines + incompleteOnlyCoveredLines === coveredLines` with `composeTestpilotReportShards` totals.
- An unrelated incomplete test does not downgrade lines covered by a complete test. A late shard that reports only zero hits while completing a test upgrades those lines from `incomplete_tests_only` to `complete_test_covered` without changing `coveredLines`.

## Boundaries and open work

- This module is internal to `@ctr/evidence` and is not re-exported from the package entrypoint or wired into the TestPilot pack or runtime.
- It never executes tests, selects a CI policy, authenticates caller-supplied provenance, or accesses live GitHub check runs.
- Live GitHub Checks API reads, sandbox execution, and owner decisions on CI policy and full issue acceptance criteria remain open.
