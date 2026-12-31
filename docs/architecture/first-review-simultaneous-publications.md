# Simultaneous first-review publications

When verified publications for different admitted bindings reach the same pull
request at the same millisecond, the PR latency summary reports one winning
identity using the existing deterministic order: publication time, admission
time, run ID, case ID, head digest, then receipt ID. A binding includes the run,
case, corpus, configuration, and head, so observations from separate heads do
not share a start time. Multiple receipt IDs for one binding are retries; an
exact duplicate ID and timestamp is idempotent, while the same ID with a
conflicting timestamp is rejected.

The reported winner measures the earliest observed verified review for that PR
within its pinned configuration group. `caseCount` counts mapped admissions,
`observedCases` counts mapped bindings with a publication at or before the
observation cutoff, and `late` classifies each observed duration against the
deadline (strictly greater is late). Publications after the cutoff do not
contribute yet. Admissions without mappings remain in `unresolvedMappings`;
they do not become PR observations. The first-review preset totals continue to
count the same admission and publication evidence at group level.

This is a synthetic offline evaluation of deterministic aggregation. It does
not measure live GitHub delivery timing, establish production telemetry, or
change any baseline claim.
