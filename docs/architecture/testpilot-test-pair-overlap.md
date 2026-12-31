# TestPilot pair overlap comparison

`compareTestpilotTestPairOverlap` is an internal, pure, offline helper in `@ctr/evidence` that compares two explicitly selected tests across the same changed lines using `buildTestpilotTestFootprint`.

## Input assumptions and validation

- `binding` must carry a valid repository identifier and immutable lowercase 40- or 64-digit head SHA.
- `firstTestId` and `secondTestId` must match the trusted test ID pattern and must be distinct (`TestpilotPairSelectionError('identical')` when equal).
- Both selected test IDs must exist in the admitted `reports` list (`TestpilotPairSelectionError('unknown')` otherwise).
- `reports` are snapshotted once (own-property check, binding match, unique valid test ID, `TEST_PAIR_OVERLAP_MAX_REPORTS = 64`) before being delegated to `buildTestpilotTestFootprint`, which enforces byte-size, format, provenance, attribution, changed-line and association limits via `buildTestpilotLineMap`.
- `changedFiles` are snapshotted and normalized through `indexChangedLines`, sorted deterministically by repository-relative path code-unit order.
- LCOV `TN` labels and report contents never establish test identity, execution or completeness. A trusted caller must verify repository/head binding, report isolation, completeness and execution before invoking this helper.

## Range-based partitioning

Per changed file path, the function intersects sorted, disjoint inclusive ranges from `buildTestpilotTestFootprint` using two-pointer sweeps without enumerating individual line numbers. Every changed line belongs to exactly one of ten mutually exclusive buckets:

- `sharedCovered`: hit reported by both tests.
- `firstHitSecondMissed` / `secondHitFirstMissed`: hit reported by one test and explicit zero-hit miss (`uncovered`) reported by the other.
- `firstHitSecondNotInstrumented` / `secondHitFirstNotInstrumented`: hit reported by one test while the other reported the file without instrumenting those lines.
- `firstHitSecondAbsent` / `secondHitFirstAbsent`: hit reported by one test while the file was absent (`reported: false`) from the other test's report.
- `bothMissed`: explicit zero-hit miss in both reports.
- `noHitUninstrumented`: both tests reported the file, neither hit, and at least one side lacked instrumentation on the range.
- `noHitAbsent`: at least one test omitted the file and neither test hit the range.

Swapping `firstTestId` and `secondTestId` mirrors the directional fields and summary counts exactly while preserving symmetric buckets and file ordering. Disjoint hunks stay separate, and overlapping hits or duplicate report entries count once. Emitted ranges across all files and buckets are capped at `TEST_PAIR_OVERLAP_MAX_RANGES` (100,000), throwing `NormalizationError('size_limit')` rather than truncating.

When `changedFiles` is empty, `buildTestpilotTestFootprint` still runs to validate the admitted reports and binding, and the comparison returns `files: []` with zeroed summary counts.

## Evidence ceiling and scope

- Every returned projection is deeply frozen and carries `evidenceLevel: 'model_inferred'`, `executionClaimed: false`, and `omissionRecommended: false`.
- Missing files and uninstrumented regions are never collapsed into explicit misses or unique coverage.
- This module makes no recommendation to omit or skip tests, performs no external calls, and is not exported from `packages/evidence/src/index.ts` or wired into a runtime or tool pack.
- Live GitHub Checks API reads, sandboxed Tier 0 execution, trusted per-test report collection and owner sign-off on issues #377 and #432 remain open.
