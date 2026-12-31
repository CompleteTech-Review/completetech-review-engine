# TestPilot per-test changed-code footprint

`buildTestpilotTestFootprint` is an internal, offline module in `@ctr/evidence` that inverts `buildTestpilotLineMap` into a deterministic per-test inventory of changed file ranges.

## Input assumptions

All inputs are passed straight through to `buildTestpilotLineMap`, which owns validation and snapshotting:

- `binding` must carry a valid repository identifier and immutable lowercase 40- or 64-digit head SHA.
- `changedFiles` must contain valid repository-relative paths and inclusive head-side line ranges.
- `reports` must be independently attributed per-test LCOV or Cobertura reports bound to the exact same `repository` and `head`, with unique trusted `testId` values, `attribution: 'per-test'`, format, tool provenance and raw bytes.
- LCOV `TN` labels and report contents never establish identity, authorization, execution or completeness.
- A trusted caller must verify repository and head bindings, report isolation, completeness and execution before invoking this helper, and revalidate the head before using the output.

## Behavior

The function invokes `buildTestpilotLineMap` once on the admitted inputs and inverts its covered interval stream directly without expanding files into individual lines:

- Tests and file paths preserve the deterministic code-unit sort order produced by the line mapper, so reordering input reports produces an identical result.
- Adjacent covered intervals are merged only when they belong to the same `testId` and the same file `path`. Separate files sharing identical line numbers are never merged.
- Each test retains an entry for every changed file, including tests with zero attributed hits (`coveredLines: 0`).
- `reported: false` means the file was absent from that test's report (`covered`, `uncovered` and `notInstrumented` are all `[]`). Reported files keep explicitly zero-hit `uncovered` ranges and missing-record `notInstrumented` ranges distinct.
- An empty report list returns `tests: []` rather than implying zero coverage.
- When `changedFiles` is empty, `lineMap.files` is empty and the footprint returns `tests: []`.
- Output range-to-test associations are bounded by the same 100,000 association limit as `buildTestpilotLineMap`; excess is rejected with `NormalizationError('size_limit')` rather than truncated.

## Boundaries and open work

- Coverage is contextual evidence only. This module never infers a passing check, never recommends skipping tests and never calls GitHub.
- This module remains internal to `@ctr/evidence` and is not re-exported from the package entrypoint or wired into the TestPilot pack or runtime.
- Live GitHub Checks API reads, sandbox execution, trusted per-test coverage collection and owner sign-off on the full issue acceptance criteria remain open.
