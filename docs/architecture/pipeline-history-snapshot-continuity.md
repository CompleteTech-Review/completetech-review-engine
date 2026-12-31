# PipelineGuard Actions history snapshot continuity

`comparePipelineRunHistorySnapshots` compares two caller-authorized observations
for the same repository, head SHA, and expected workflow identities. It runs
`projectPipelineRunHistory` independently on each observation, so each gets the
existing validation, stale-head filtering, duplicate handling, and attempt
ordering rules.

Changes are identified by workflow ID, run ID, and attempt number. The comparison
reports a previously completed attempt when it is present with a different
completed conclusion, or when it is absent from a current observation marked
complete. A later successful attempt does not hide changes to earlier attempts.
Identical duplicate rows remain idempotent, while contradictory duplicate data
and a run ID reused across workflows retain the projector's errors.

A truncated current observation may support a conclusion-change report for an
attempt it contains, but cannot support an absence claim. Pending attempts are
not treated as completed conclusions. The output is informational: absence of a
run or attempt does not establish workflow health, and these observations do not
prove that GitHub history is complete, authentic, or reproducible. The caller is
responsible for authorization, observation completeness, and supplying the
expected workflow set.

This is an internal `@ctr/evidence` module. It performs no network requests,
workflow execution, publication, or shared package export changes.
