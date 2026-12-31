# PipelineGuard run attempt status progression

`comparePipelineRunStatusProgression` compares two caller supplied snapshots by
passing each through `projectPipelineRunHistory`. Both snapshots must use the
same repository, head SHA, and expected workflow identities. Stale heads and
unrelated workflows follow the projector's existing filtering rules.

Observations are keyed by workflow ID, run ID, and attempt number. Only attempts
present in both projections are compared, so a missing record, including one
from a truncated page, never implies a removal or regression. A higher attempt
is independent: a successful retry after a failed attempt does not rewrite the
earlier attempt's terminal evidence.

The bounded output is sorted by workflow ID, run ID, and attempt. It can report
pending status changes, first completion, repeated identical terminal evidence,
a completed attempt returning to pending, or a changed completed conclusion.
Skipped and cancelled are terminal conclusions and are compared like other
conclusions. The module emits status metadata only; it does not read logs, call
GitHub Actions, execute workflows, or claim reproduction. It is internal and is
not exported from the package entry point.
