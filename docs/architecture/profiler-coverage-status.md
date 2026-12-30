# CostWise profiler coverage status

`evaluateCostWiseProfilerComparison` accepts a bounded, caller-authenticated
review snapshot containing findings, profiler comparisons and finding
associations. Comparison input requires workload, scenario, metric, units,
baseline and current revisions and values, workload sizes, opaque sample IDs,
tier and source. Associations bind a comparison to a review and finding and
carry the verification and outcome claims.

The adapter preserves the evidence level from the supplied finding and only
raises it for a verified, confirmed comparison whose identity fields match,
whose current revision is the review head, and whose workload sizes are equal.
It never derives a match from sample count, value direction, or approximate
identity. Sample IDs are opaque and must be unique across the snapshot.

Cards and the summary distinguish absent profiler input from supplied input
that cannot support a finding. An associated missing baseline and unequal
workload sizes receive separate statuses. Unrelated or unverified comparisons
report that no verified comparison supports the finding. Incomplete reviews
report unknown availability. A valid comparison for one finding does not alter
the status or evidence level of another finding.

Input bounds are 1,000 findings, 2,000 comparisons and associations, and 500
sample IDs per comparison; IDs are nonblank and at most 200 characters. This
pure adapter does not authenticate caller claims or read provider data. It
creates no synthetic matches and does not evaluate prices, billing requests,
cost deltas or generic CI policy. Tier and source flow to the existing
CostWise CI evaluator, where confirmed runtime evidence can raise a finding to
`runtime_verified` and confirmed test evidence to `test_reproduced`.
