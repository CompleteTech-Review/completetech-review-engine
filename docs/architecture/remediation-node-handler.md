# Re-review node dispatch handler

`createRemediationNodeHandler` adapts the typed `re_review` handler slot in
`dispatchWorkflowNode` to `executeRemediationCycles`. Dispatch supplies the
validated pinned node that it selected after graph replay. The caller binds an
authorized run identity, the existing `CycleOperations`, an optional trusted
verification cap and an optional cancellation signal. The helper does not
authorize the run; its caller must bind those values to the same admitted,
pinned workflow.

The cycle executor owns the bounded loop, validates prior records while holding
the store lock, records each verification result and returns `resolved` only
when the recorded verifier result is resolved. Reaching the effective limit
with unresolved findings returns `incomplete`. Dispatch's successful execution
record describes handler execution; consumers must inspect the handler output
for the product outcome. A failed handler produces a failed terminal record,
which blocks descendants during subsequent graph replay.

The focused test uses a local locked store to seed an unresolved cycle, resumes
from that partial history through a restarted dispatch, and replays the
completed dispatch ledger without repeating verification. It also covers
incomplete output, blocked predecessors, cancellation and mismatched stored
configuration. No verification action or spending policy is defined here.
Authorization, production operations, durable cross-worker locking, atomic
ledger/output persistence, and enforcement of spending and timeout policy
remain caller and integration responsibilities.
