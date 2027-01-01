# PipelineGuard coverage and outcome parity replay

The focused replay in `packages/evidence/test/pipeline-coverage-outcome-parity.test.ts`
feeds each labeled before/after history through local page readers. Coverage uses
the resulting projections; `projectPipelineWorkflowOutcomeDelta` receives the
same original normalized rows plus the reader's per-side truncation state. Retry
attempts cross the page boundary to exercise aggregation across pages.

The complete pair independently expects one lost observation, one newly observed
pending workflow, and three retained workflows. The outcome projection separately
classifies the absent workflow as missing, the present run as pending, the
successful latest retry as all-success, the removed failing workflow as missing,
the continuing failure as still-failing, and the failure after a successful
baseline as newly-failing. Contributing failure evidence includes the exact
workflow, run, attempt, and conclusion.

Completeness is varied independently on each side. An incomplete baseline
prevents a newly-failing conclusion, while an incomplete current side still
exposes an observed failure and marks it truncated. In either direction, an
incomplete side prevents a coverage loss conclusion; new observations remain
visible.

## Local false positives

None observed in this synthetic replay. A present pending run is observed
coverage but is not treated as success or failure. A failure already present on
the baseline and still present on the current head is not counted as newly
failing. The replay does not treat a removed failing run as proof of recovery.

## Local misses

None observed in this synthetic replay. The test asserts each labeled transition
and the exact run attempt that contributes to the newly-failing result, including
when retry attempts arrive on separate pages.

## Unsupported cases

This offline replay does not establish real-world precision, recall, or an
external evaluation floor. Incomplete history cannot establish workflow removal
or prove that an unobserved failure is absent. It does not execute scanners,
access GitHub REST, or change external coverage floors.
