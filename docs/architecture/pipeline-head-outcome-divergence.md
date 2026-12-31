# PipelineGuard workflow conclusions on one reviewed head

`projectPipelineHeadOutcomeDivergence` compares distinct Actions runs for each
expected workflow in a single repository at a single head SHA. The caller
authorizes the sources, supplies normalized records and marks any cut-short
history as `truncated`. The helper assumes stable input arrays and uses
[the run history projector](pipeline-run-history.md) for validation, filtering
and retry selection.

The projector accepts 1–64 unique workflow IDs of up to 256 UTF-16 code units
and at most 500 records before filtering or deduplication. Repository IDs, run
IDs and attempt numbers must be positive safe integers. Head SHAs must have 40
lowercase hexadecimal digits. Invalid records, foreign repositories and
conflicting duplicates reject the request. The result retains the scope,
history status, truncation flag and counts of identical replays, other heads
and unrelated workflows.

## Reading the result

Only the highest observed attempt of each run contributes. If run 10 fails
on attempt 1 and succeeds on attempt 2 while run 2 fails on attempt 1, the
workflow has two conclusion groups. The failure cites run 2, attempt 1.
The success cites run 10, attempt 2. If run 10 then has a queued attempt 3,
its only entry moves to `pendingRuns` with that attempt and status. The
remaining failure alone cannot establish disagreement.

Groups use exact conclusions, so even `failure` and `timed_out` differ.
Workflow IDs and conclusions sort lexically. Sources within each group and
pending runs sort by numeric run ID for stable presentation. Run IDs convey
no chronology. Gaps in earlier attempt numbers remain unknown and can be
examined separately with [attempt coverage](pipeline-attempt-coverage.md).

| Workflow observations                                                                             | Assessment               |
| ------------------------------------------------------------------------------------------------- | ------------------------ |
| Truncated history, even if observed conclusions differ                                            | `inconclusive`           |
| At least two different completed conclusions on an untruncated head, even with other runs pending | `divergent`              |
| At least two runs, all completed with one conclusion on an untruncated head                       | `no_observed_divergence` |
| Missing workflow, too few runs or pending work without an observed conflict                       | `inconclusive`           |

Only divergent workflows appear in `divergentWorkflowIds`. Missing workflows
leave the inventory missing or incomplete while other workflows retain their
own assessments. Truncation can hide a superseding retry for any run, so all
workflows retain their observed sources but withhold a verdict.

This private, offline projection has a `static_tool` evidence ceiling. A
disagreement cannot establish flakiness or cause. Agreement cannot establish
a passing check. The helper fetches no logs, runs no workflows, publishes
nothing and supplies no reproduced evidence.
