---
'@ctr/review': minor
---

Add an optional annotation delivery path to `createAggregateCheckLifecycle.complete()` compatible with `CheckRunClient.appendAnnotations`. When non-empty annotations are provided, the lifecycle verifies current check identity and `in_progress` state, snapshots the entries, reuses bounded completion output, and delegates batching to `appendAnnotations` before the terminal update. Concurrent completions, partial or ambiguous appends, cancellation during or after append, and post-append completion failures move the lifecycle to `update_uncertain` without replaying the list or reporting success. Callers without annotations, the check name, conclusions and the GitHub client remain unchanged.
