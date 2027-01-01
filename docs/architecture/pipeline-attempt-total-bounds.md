# PipelineGuard missing-attempt total bounds

`projectPipelineRunHistory` accepts any positive safe integer attempt ordinal up to
`Number.MAX_SAFE_INTEGER`. While a single run's missing intervals are disjoint
subsets of `[1, Number.MAX_SAFE_INTEGER - 1]`, summing missing-attempt counts across
multiple sparse runs inside one workflow or across multiple workflows can exceed
`Number.MAX_SAFE_INTEGER`.

Unchecked IEEE-754 addition silently loses precision once totals pass
`Number.MAX_SAFE_INTEGER` (for example, returning `9007199254740992` instead of a
bounded failure).

## Guarded accumulation

`assessPipelineAttemptCoverage` adds attempt counts through a `addSafeCount` helper
that checks `right > Number.MAX_SAFE_INTEGER - left` before adding. It applies this
check during:

- Per-run interval summation in `computeMissingIntervals`
- Per-workflow aggregation in `assessWorkflowCoverage`
- Report-wide aggregation in `assessPipelineAttemptCoverage`

When any sum would exceed `Number.MAX_SAFE_INTEGER`, it throws
`PipelineRunHistoryError('size_limit')`, reusing the existing bounded error
vocabulary. Invalid or negative inputs throw `PipelineRunHistoryError('invalid_input')`.

## Failure and interval invariants

- Compact `{ start, end }` missing-attempt intervals are still computed in
  `O(k log k)` time over observed ordinals without iterating absent ordinals.
- Exact boundary totals equal to `Number.MAX_SAFE_INTEGER` succeed both within one
  workflow and split across workflows.
- Replayed rows are deduplicated by `projectPipelineRunHistory` before totals are
  summed, and reordered records produce identical reports.
- Overflow throws before returning any report object, so no partial coverage report
  or inferred conclusion escapes on failure, and the input projection is untouched.
- Pending latest attempts and truncated pagination flags remain visible alongside
  exact boundary totals and still fail with `size_limit` on overflow.
