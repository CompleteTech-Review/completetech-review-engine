# Offline Helm CronJob history retention comparison

`compareHelmCronJobHistoryRetention` compares effective
`successfulJobsHistoryLimit` and `failedJobsHistoryLimit` values for rendered
`batch/v1` CronJobs in two projected Helm inventories. The caller supplies each
effective value bound to its template path and document index. This is required
when a chart value or Kubernetes default cannot be resolved from the normalized
render evidence; an omitted value is unresolved, and a supplied value must be a
nonnegative safe integer. Zero is a valid explicit value.

CronJobs match by effective namespace and name. Template path and document index
are source coordinates, so a moved CronJob still matches and each reported
change carries both source locations. Renamed resources, additions and removals
are not treated as history reductions. Duplicate effective identities and
duplicate source bindings are rejected as ambiguous input. Success and failure
limits are compared independently. A positive count reduced to zero receives a
distinct code from a reduction that leaves some history retained.

Findings are emitted only for complete inventories with the same chart name and
caller-supplied render context. Partial or failed inventories and differing
render contexts produce no changes. The `static_tool` evidence describes only
configuration values in the supplied renders. It does not establish that any
CronJob ran or that any completed Job was deleted. The caller is responsible for
the trust, completeness and comparability of inventories, effective values and
render context keys.
