# TestPilot sharded hunk confidence

`buildTestpilotShardedHunkConfidence` is an internal, pure, offline evidence projection in `@ctr/evidence` that intersects file-level ranges from `buildTestpilotShardCoverageConfidence` with caller-identified diff hunks.

## Problem and design

`buildTestpilotHunkAttribution` expects complete per-test coverage reports, whereas `buildTestpilotShardCoverageConfidence` handles sharded reports and returns file-level confidence ranges that may merge across adjacent hunks. This projection preserves the original hunk boundaries while retaining shard completeness, test contributor groups, missing shard identities, and repository/head bindings.

## Behavior

- Validates hunk files for sparse arrays, hunk ID format, per-file ID uniqueness, safe positive line bounds, and non-overlapping intervals. Adjacent hunks remain distinct even when they intersect the same coalesced file confidence range.
- Forwards all binding, expected shard inventory, received shard, provenance, duplicate/conflict, normalization (LCOV and Cobertura XML), and size/work checks to `buildTestpilotShardCoverageConfidence` without modifying existing modules.
- Carries `evidenceLevel: 'model_inferred'`, the verified repository/head `binding`, `complete`, `tests`, and `missing` shard identities verbatim.
- Counts each changed line once per hunk, per file, and in `summary`, partitioning into three disjoint totals:
  - `completeTestCoveredLines`: covered by at least one test with all expected shards received (any incomplete tests covering the same lines remain recorded in `incompleteTestIds`).
  - `incompleteOnlyCoveredLines`: covered solely by tests missing at least one expected shard.
  - `unobservedLines`: changed lines with no observed positive hits.
- Classifies each hunk as `complete_test_covered`, `incomplete_tests_only`, `mixed`, or `no_observed_hits`, with `hasIncompleteOnlyCoverage: incompleteOnlyCoveredLines > 0`.
- Reconciles per-file and summary totals against `buildTestpilotShardCoverageConfidence`.
- Never infers test failure or positive hits from missing shards, zero-hit lines, or uninstrumented lines.
- Enforces the 100,000 emitted hunk-to-test-ID association cap with `NormalizationError('size_limit')`.
- Produces deterministic output sorted by file path, hunk start, range start, and test ID regardless of input ordering.

## Offline boundary and open work

- This module is internal to `@ctr/evidence` and is not re-exported from the package entrypoint or connected to the TestPilot runtime.
- It performs no sandbox execution, no test execution, no GitHub Checks API calls, and no authentication of caller-supplied provenance.
- Live GitHub Checks API reads, Tier 0 sandbox execution, and owner decisions on CI policy and full issue acceptance criteria remain open.
