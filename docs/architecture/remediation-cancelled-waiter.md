# Remediation cancellation while waiting for a lock

`executeRemediationCycles` acquires a store lock for one run and node before it
reads cycle history, verifies, or appends. A caller cancelled while waiting may
acquire the lock later, so the executor checks its captured `AbortSignal` again
inside the lock and before listing history. That check must happen before any
verification or append. The store's `withLock` implementation must serialize
all these operations across every executor that can access the same run and
node; a process local mutex is insufficient when workers share durable state.

`apps/worker/test/remediation-cancelled-waiter.test.ts` uses an in-memory store
with per-run-and-node queues and barriers around append. It commits a cycle,
holds the active executor until an acknowledgement can be lost, queues and
cancels a second caller, then lets a third caller recover. The unresolved case
checks that the cancelled caller does no list, verification, or append work and
that recovery resumes at the next cycle under the tighter supplied cap. The
resolution case checks that replay returns the committed resolution without
verification, while a different run proceeds under its independent lock.

These tests establish the executor behavior against a deterministic store
contract. They do not establish cross-process locking, durable commit behavior,
or cancellation behavior of a production integration. Those remain to be
verified when the worker is connected to its durable store and workflow.
