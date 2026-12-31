# Outbox recovery with partial worker capacity

`packages/queue/test/outbox-partial-capacity-recovery.test.ts` uses a recording
in-memory store, deferred confirmations and opaque reference IDs to exercise
passes sharing a fixed worker pool. With two workers, it holds a targeted pass
inside confirmation, lets a polling pass claim three rows with its one remaining
worker, then aborts only the polling pass after its first send. The test checks
that its sent-but-unconfirmed and unsent leases all count as recoverable, none
are confirmed, and the targeted lease can still confirm. After modeled lease
expiry, a fresh dispatcher claims and confirms all three outstanding rows; its
recorded send peak reaches the configured two workers.

A second ordering starts the targeted pass first, then a polling pass, holds two
poll confirmations, and interrupts the targeted pass occupying the third worker.
Polling then confirms all of its rows. The fixture also makes a subsequent claim
unavailable and checks that it has no claimed or queued rows. All ordering uses
promise gates; the tests do not sleep or contact SQS or a database.

The fixture models claims, lease expiry, confirmation and unavailable claims in
one process. It verifies dispatcher counters, reference identities, and worker
capacity across these controlled interleavings. It does not prove database
transaction isolation, persisted lease expiry, process restart recovery, queue
durability, or hosted service behavior; those require integration and
deployment evidence.
