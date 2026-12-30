# Retry deadline regressions

`compareRetryDeadlineRegressions` compares caller-normalized retry policy snapshots
from two revisions of the same repository. Each snapshot declares whether its
inventory is complete, and callers provide the operation IDs they explicitly
matched between revisions. Duplicate policy IDs or duplicate matched IDs are
invalid. The helper assesses each schedule by calling
`assessRetryTimeEnvelopes`; it does not implement retry arithmetic or infer delay
bounds.

For a matched operation, source bindings are compatible when both envelope checks
have a source in the same repository and at the same path. The snapshot validator
also requires each source repository and revision to agree with its snapshot.
Source line and revision may change between snapshots. A transition from `fits`
to `exceeds` is a regression and includes both worst-case totals, deadlines and
source locations. Schedules already exceeding their deadlines are reported under
`existingOverruns`. Missing or unsafe envelope evidence, incompatible bindings,
unmatched IDs and incomplete snapshots are reported as unassessable.

Results are sorted by operation ID and marked `static_tool`. They describe only
the normalized snapshots supplied by the caller; they do not establish repository
provenance or runtime retry behavior, run fault injection, or select retry
defaults. Incomplete inventories never produce a regression claim.
