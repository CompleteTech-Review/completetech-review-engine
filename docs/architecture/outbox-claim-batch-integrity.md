# Outbox claim batch integrity

Before launching any queue send in `OutboxDispatcher.dispatchOnce`, the
dispatcher validates and captures a detached claim batch in one pass:

- The claim result must be an array whose length does not exceed the pass limit
  (`1` for targeted claims, `batchSize` otherwise). Overclaims are rejected
  before reading any array entry, so excess elements are never inspected.
- Every index from `0` to `length - 1` must be an own property of the returned
  array. Sparse holes reject the whole batch before sibling sends start.
- Each entry and its nested `reference` must be non-null objects. A targeted
  claim must match the requested reference version and identifier.
- Reference identities `(version, id)` must be unique within a single claim
  batch. Conflicting leases for the same reference in one batch are rejected
  before any send is attempted.

When validation succeeds, the dispatcher proceeds with a new dense array holding
shallow copies of each lease and its nested reference object. Uniqueness is
checked per pass, so legitimate redelivery of the same reference in later passes
and targeted claims remains unchanged.

When validation fails, no send, confirmation, or deferral is started. The
dispatcher emits the existing fixed `claim` / `failed` / `store` diagnostic event
without identifiers or raw errors, returns `unavailable: true` with `claimed`
and `recoverable` set to the returned batch length (or `0` for a non-array), and
releases its reserved worker slots so later valid passes can use full
concurrency. No queue provisioning or wire protocol behavior changes.

`packages/queue/test/outbox-claim-batch-integrity.test.ts` covers a sparse hole
after a valid row, batch and targeted overclaims without inspecting excess
entries, conflicting leases for one reference, worker-slot recovery on a later
valid pass, detached batch capture, and legitimate redelivery across passes and
targeted claims. These are in-process dispatcher tests; they do not prove
database transaction behavior or hosted queue durability.
