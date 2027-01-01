# TestPilot per-hunk observation gaps

`buildTestpilotHunkObservationGaps` is an internal, offline projection over `buildTestpilotLineMap` and a sibling to `buildTestpilotHunkAttribution`. While `buildTestpilotHunkAttribution` reports the union of covering test IDs and covered-line counts per hunk, this helper retains the per-test observation breakdown that explains why a hunk lacks observed hits.

For each caller-identified hunk and each trusted per-test report, the projection reports:

- `reported: false` when the file was omitted from that report (with empty `covered`, `uncovered` and `notInstrumented` lists and zero counts).
- `reported: true` when the file was present in that report, separating:
  - `covered` ranges (merged when adjacent within the same hunk and test, never across hunk boundaries),
  - `uncovered` ranges for explicit zero-hit instrumentation records, and
  - `notInstrumented` ranges for changed lines outside that report's instrumentation records.

Hunk IDs must be unique within each file and may repeat in different files. Adjacent hunks are preserved as distinct entries even when the line mapper merges their covered interval; overlapping hunks are rejected. Ranges are intersected by endpoints without expanding large spans into individual lines. All binding, provenance, attribution, path, byte-size and work-limit validation is reused from `buildTestpilotLineMap` once, and emitted hunk-to-test associations and observation records are capped at 100,000 (`NormalizationError('size_limit')`).

The per-hunk union fields (`testIds`, `coveredLines`, `changedLines`) and summary totals (`changedLines`, `coveredLines`) are reconciled against `buildTestpilotLineMap` and match `buildTestpilotHunkAttribution`.

## Why absent evidence cannot establish a failed test

Missing coverage observations—whether from an omitted file (`reported: false`), lines outside instrumentation (`notInstrumented`), or an empty report list—only show that no hit was observed in the supplied reports. They do not establish that a test failed, ran, was skipped, or was non-executable. This projection performs no CI reads, introduces no new evidence levels, and is not exported from the `@ctr/evidence` package entrypoint.
