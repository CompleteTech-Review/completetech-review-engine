# TestPilot coverage islands

`buildTestpilotCoverageIslands` is an internal, offline module in `@ctr/evidence` that groups changed files and tests connected by positive recorded coverage on changed lines.

## Input assumptions

All inputs pass directly to `buildTestpilotLineMap`, which owns validation, snapshotting and resource bounds:

- `binding` must carry a valid `owner/repo` identifier and immutable lowercase 40- or 64-digit head SHA.
- `changedFiles` must contain valid repository-relative paths and inclusive head-side line ranges.
- `reports` must be independently attributed per-test LCOV or Cobertura reports bound to the exact same `repository` and `head`, with unique trusted `testId` values, `attribution: 'per-test'`, format, tool provenance and raw bytes.
- LCOV `TN` labels and report contents never establish identity, authorization, execution or completeness.
- A trusted caller must verify repository and head bindings, report isolation, completeness and execution before invoking this helper, and revalidate the head before using the output.

## Behavior

The module builds a bipartite graph between changed file paths and test IDs directly from `buildTestpilotLineMap`:

- An edge `(file, testId)` is added only when `testId` appears in a `file.covered` interval (positive hit on a changed line). Zero-hit `uncovered` records, `notInstrumented` lines, absent files (`reported: false`) and hits outside changed lines never create edges.
- Connected components are computed with an iterative stack traversal over the bipartite adjacency lists. File pairs are never materialized and line ranges are never expanded into individual lines.
- Each island contains code-unit sorted `files`, code-unit sorted `testIds`, and the unique `coveredLines` count summed across the file's disjoint covered ranges from `buildTestpilotLineMap` (overlapping hits from multiple tests on the same line are counted once; identical line numbers in distinct paths are counted separately).
- Changed files without any positive-coverage edge are returned in code-unit sorted `unlinkedFiles`.
- Output objects and arrays are frozen and preserve the admitted `binding`. Reordering `changedFiles` or `reports` produces an identical result.
- Unique bipartite edges are bounded by `COVERAGE_ISLANDS_MAX_EDGES` (100,000), matching `buildTestpilotLineMap` and `buildTestpilotTestFootprint`. Excess is rejected with `NormalizationError('size_limit')`.

## Boundaries and open work

- Coverage islands describe recorded associations in the admitted reports only. They must not be used to recommend skipping tests, claim that tests passed, or claim completeness when reports are missing or partial.
- This module remains internal to `@ctr/evidence` and is not re-exported from the package entrypoint, wired into tool execution, or used in blocking policy.
- Live GitHub Checks API reads, sandbox execution, trusted per-test coverage collection and owner sign-off on the full issue acceptance criteria remain open.
