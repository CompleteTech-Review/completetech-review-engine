# Outbox confirmation acknowledgement loss across dispatcher replacement

`packages/queue/test/outbox-confirmation-commit-replay.test.ts` uses the real
`OutboxDispatcher`, a shared in-memory lease store with a deterministic clock,
and a queue receiver that records opaque references. It exercises both
targeted and polling passes when confirmation throws after a successful send.
The fake store injects the lost response either before committing confirmation
or after committing it, then a newly constructed dispatcher resumes against
the same rows.

When confirmation committed before its response was lost, the row remains
confirmed. A later pass cannot claim it or send it again, including after the
original lease expiry. When confirmation did not commit, the old lease keeps
the row unavailable until expiry. The replacement then claims it with a fresh
owner and epoch and sends the identical opaque reference. The receiving-side
record shows that this recovery can deliver the same reference twice; the
outbox protocol provides at-least-once delivery, not exactly-once receipt.

The polling case also confirms a sibling row successfully during the first
pass. That confirmation remains effective after dispatcher replacement while
the primary row follows its respective commit or rollback path. Phase events
record `send/ok` followed by `confirm/unavailable` with reason `store`, and the
pass marks the uncertain row recoverable because the dispatcher cannot infer
whether the confirmation transaction committed.

This is a contract-level in-memory exercise. It does not prove a production
store's transaction or durability behavior, process or host restart recovery,
hosted queue persistence, or deduplication at a consumer. Those require evidence
from the actual store, queue, and receiving application. Queue protocol,
retry defaults, hosted queue configuration, and alert routing are unchanged.
