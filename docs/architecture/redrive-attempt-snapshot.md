# Redrive attempt snapshot

`decideDeliveryRedrive` reads each attempt record's `attemptId`, `completedAt`, and `outcome` once, validates those primitive values, checks for replay conflicts against previously stored snapshots, and stores a fresh plain `{ attemptId, completedAt, outcome }` object in its internal map. It also copies validated `unresolvedRequestIds` into a local array before checking whether any unresolved request remains unmatched.

Because the decision never retains caller attempt objects and never re-reads their properties, subsequent mutations (for example, a later row mutating an earlier attempt) and changing property getters cannot alter failure counts, alert thresholds, `succeeded` vs. `unresolved` precedence, or `retryAt`. The existing saturating exponential backoff formula, the three-failure alert threshold, idempotent deduplication, and fail-closed validation are unchanged.

## Input assumptions and limits

- Callers must supply complete, authoritative evidence for a single `app` (`review` or `planner`) and positive safe-integer `deliveryId`, with safe non-negative integer timestamps and `completedAt <= now`.
- Attempt identities and unresolved request identities must be non-empty strings without leading or trailing whitespace. Duplicate attempt IDs must match both `completedAt` and `outcome`.
- This module is a pure decision helper. It does not authenticate evidence sources, lock or persist attempt histories, dispatch REST redeliveries, or emit alerts. Dispatch, storage, and live GitHub delivery integration remain outside this change and are owned by the worker scheduler and store callers.
- Reading `attempts` and `unresolvedRequestIds` uses standard JavaScript iteration; callers are still responsible for passing well-formed arrays that do not throw or mutate asynchronously during evaluation.
