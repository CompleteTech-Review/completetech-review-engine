---
'@ctr/review': minor
---

Add an optional annotation delivery path to `createAggregateCheckLifecycle.complete()` compatible with `CheckRunClient.appendAnnotations`. Concurrent completion calls are refused with a transition error; partial or ambiguous appends, cancellation during or after append, and post-append completion failures move the lifecycle to `update_uncertain` without replaying the list or reporting success.
