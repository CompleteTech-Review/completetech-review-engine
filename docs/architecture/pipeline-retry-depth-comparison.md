# Pipeline workflow retry depth comparison

`comparePipelineRetryDepth` compares normalized Actions run history for separately
scoped baseline and current heads in one repository. It reports, per requested
workflow, the maximum attempt ordinal across fully observed successful runs and all
run IDs tied at that maximum. A smaller, equal, or larger maximum is classified as a
decrease, unchanged depth, or increase.

The helper uses `projectPipelineRunHistory` independently for each supplied head,
then `assessPipelineAttemptCoverage` to reject attempt histories with missing
ordinals. A workflow is comparable only when its input is not truncated, it has at
least one run, every latest attempt is completed successfully, and no run has an
attempt gap. Pending attempts, any completed non-success outcome, absent workflows,
gaps, and known truncation withhold a definitive comparison. Exact duplicate rows
are removed by the normalizer; contradictory duplicates and repository scope
mismatches fail with a history error.

The maximum is selected across all qualifying runs, regardless of input ordering,
run ID, or chronology. Thus a newer first-attempt success does not hide an older
successful run that required more attempts. All run identities at the maximum are
retained in ascending run ID order.

This is an internal offline evidence helper. It does not fetch GitHub data, inspect
raw logs, infer elapsed time or causes, execute workflows, or establish deployment
success. Results depend on the caller supplying the correct workflow inventory,
authorized repository/head scopes, and complete normalized records. Undetected
omissions cannot be identified; known truncation and observed ordinal gaps are
reported as non-comparable.
