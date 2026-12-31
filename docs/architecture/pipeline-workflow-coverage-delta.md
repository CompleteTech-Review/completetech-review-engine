# PipelineGuard workflow coverage delta

`comparePipelineWorkflowCoverageDelta` compares two results produced by
`projectPipelineRunHistory` for different heads of the same repository. Both
projections must use the same requested workflow inventory. The caller supplies
already-authorized normalized history; the comparison performs no reads or other
side effects and remains internal to `@ctr/evidence`.

Coverage is based on whether each projected workflow has at least one observed
run. Pending runs and completed runs with any recognized conclusion both count
as observations. The delta reports workflows observed on both heads as retained,
only on the after head as new, and only on the before head as lost. A workflow
absent on both sides is marked missing. These labels describe observations and
do not establish workflow deletion or test success or failure.

A lost workflow is reported only when neither projection has `truncated: true`,
which means both history page sequences reached an explicit final page. A
missing workflow in a fully read inventory does not itself make the page
sequence incomplete. If either sequence is truncated, unobserved workflows
cannot be called lost. New and retained observations remain factual even when
one sequence is truncated.

The result preserves each side's aggregate history status and each workflow's
status separately from coverage. For example, a pending run is retained coverage
with `pending` status, and a completed run with conclusion `failure` is observed
coverage with `completed` status. Rerun attempts and conclusions remain on the
original projections and are not rewritten by this comparison.

The comparison rejects projections from different repositories or with
different workflow inventories. It assumes each projection came from the
existing scope-validating projector or paged reader. It does not fetch Actions
history, poll or execute workflows, publish results, infer workflow deletion, or
claim a test outcome from run presence.
