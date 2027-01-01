# Retry delay ceiling growth

`compareRetryDelayCeilingGrowth` compares caller-normalized retry-time-envelope
records from two revisions of one repository. The caller supplies complete
inventory flags and explicitly matched policy IDs. Each matched record must have
a trusted source identity bound to its snapshot and one explicit maximum delay
for each actual retry, aligned with its total attempt count.

The comparison takes the largest supplied retry delay in each policy and reports
growth only when the after value is larger. It does not infer exponential or
other backoff formulas, add delays together, apply a global latency threshold, or
execute retries. Different schedules with the same maximum stay quiet. Missing
bounds, inconsistent attempt counts, unsafe duration values, incompatible source
bindings, unmatched policies and incomplete snapshots remain unassessable.

Results are sorted by policy ID and marked `static_tool`. They describe only the
normalized records supplied by the caller; they do not establish repository
provenance or runtime behavior. The caller must authenticate source identities
and bind policy records to the reviewed snapshots.
