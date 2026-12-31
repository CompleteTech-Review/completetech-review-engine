# TestPilot uncovered-line agreement

`buildTestpilotUncoveredAgreement` is an internal, offline module in `@ctr/evidence` that explains changed lines without hits by partitioning them according to exact per-test attribution from `buildTestpilotLineMap`.

## Input assumptions

- `changedFiles` is snapshotted once with `indexChangedLines` and passed into `buildTestpilotLineMap` so validation and sweep boundaries see identical ranges.
- `binding` and `reports` are validated, snapshotted and bounded by `buildTestpilotLineMap`, including repository and head equality, unique `testId`, `attribution: 'per-test'`, format, provenance, byte size and work limits.
- LCOV `TN` labels and report contents never establish identity, authorization, execution or completeness.
- A trusted caller must verify repository and head bindings, report isolation, completeness and execution before invoking this helper, and revalidate the head before using the output.

## Classification and partitioning

For each changed file, the helper sweeps interval boundaries without expanding files into individual lines. Covered lines are excluded from `files[].ranges` and retained only in `summary.coveredLines`.

Every uncovered changed line is classified into exactly one category:

- `unanimous_zero_hit`: at least one test report was supplied, every supplied report included the file, and every report recorded zero hits on the line.
- `partial_zero_hit`: at least one report recorded zero hits and at least one other report lacked the file (`absentFileTestIds`) or lacked instrumentation for the line (`uninstrumentedTestIds`).
- `instrumentation_gap`: at least one test report was supplied, no report recorded zero hits, and every report lacked either the file or instrumentation for the line.
- `no_reports`: no per-test reports were supplied (`tests: 0`).

Each emitted range lists the exact sorted `zeroHitTestIds`, `absentFileTestIds` and `uninstrumentedTestIds`. Adjacent uncovered ranges are coalesced only when `agreement` and all three test-ID lists match exactly; ranges are never coalesced across covered lines or changed-range gaps.

Across the report, the totals satisfy:

- `coveredLines + uncoveredLines === changedLines`
- `unanimousZeroHitLines + partialZeroHitLines + instrumentationGapLines + noReportsLines === uncoveredLines`

Emitted range-to-test associations are bounded by the same 100,000 association limit as `buildTestpilotLineMap`; excess is rejected with `NormalizationError('size_limit')` rather than truncated.

## Boundaries and open work

- Every result, summary and range carries the `model_inferred` evidence ceiling.
- This module never infers test failures, never recommends skipping tests and never invokes the GitHub Checks API.
- It remains internal to `@ctr/evidence` and is not re-exported from the package entrypoint or wired into the TestPilot pack or runtime.
- Live Checks API reads, sandbox execution, trusted per-test coverage collection and owner sign-off on the full issue acceptance criteria remain open.
