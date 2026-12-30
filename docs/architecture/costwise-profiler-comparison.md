# CostWise profiler comparison adapter

`evaluateCostWiseProfilerComparison` adapts caller-normalized profiler pairs to
`evaluateCostWiseCi`. A comparison can become evidence only when its trusted
review association names the same finding, workload, scenario, metric, units,
baseline revision and current revision. The current revision must equal the
review head, the baseline must exist and differ from the head, and workload size
must match across samples. Sample identities are unique across the snapshot.

Promotion requires an association with an explicit `confirmed` outcome and
`verified: true`. Sample counts and larger values do not establish a finding.
The adapter carries the supplied tier and source into the existing evaluator;
it does not infer a cost, severity or billing amount. Partial reviews return
unknown availability, while complete reviews with no comparable linked evidence
use the existing no-evidence card and summary. Elapsed time and CPU time remain
distinct metrics because metric and units must match exactly.

This is a pure adapter over bounded normalized data. `trusted: true` records the
caller's contract; it does not authenticate a review or finding association.
Callers must verify repository/head binding, evidence origin, completeness,
comparison outcome and finding correlation before invocation. No provider,
external service, pricing lookup or public package export is added.
