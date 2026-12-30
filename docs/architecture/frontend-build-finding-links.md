# Frontend build finding links

`projectFrontendBuildFindingLinks` projects caller-verified associations from normalized
check annotations to findings. Each association identifies an app, check run and original
normalized result index. That index is preserved through reconciliation, so an unresolved
earlier result cannot shift the association onto a different diagnostic. Links are emitted
only for selected runs and results in the reconciler's `countable` set. Reconciliation
continues to hold results unresolved when an upload could overlap or identical eligible
observations cannot be distinguished.

The caller supplies findings with IDs and head SHAs, and associations that it has
independently verified. Every finding head must exactly match the snapshot head. The
projection rejects duplicate finding IDs, repeated finding links, repeated result links,
unknown findings, unselected runs and noncountable result indexes. Findings may be linked
once each, and each annotation result may link to at most one finding. Missing coverage
cannot contain selected runs or associations. Output contains app/run identity, original
result index, finding ID and the fixed `static_tool` evidence level; it omits annotation
messages and cannot upgrade a finding to test or runtime evidence.

Supported inputs are the already normalized GitHub check annotation snapshot, selected
app/check-run identities, head-bound finding IDs and independently established
`(appId, checkRunId, resultIndex) -> findingId` associations. This code does not discover or
authorize checks, prove the association itself, fetch uploads, establish snapshot
completeness, persist links or update findings. Callers must source those inputs from the
authorized current-head review context and rebuild snapshots when their sources change.
The evidence level describes static diagnostic evidence only. Focused unit tests cover
index preservation, same-coordinate results across runs, selection, missing and explicit
unrelated uploads, stale heads and message omission. Live GitHub selection and caller
verification remain unproven.
