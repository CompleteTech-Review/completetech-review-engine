# Outbox lease isolation

After an outbox claim resolves, the dispatcher copies every lease and its nested
opaque reference before starting sends. This keeps the batch stable if the store
reuses or changes its returned array while a queue send is pending. Each send
also receives a separate reference object, so a queue adapter cannot change the
reference later used by confirmation or retry deferral. Settlement retains the
claimed tenant, owner, epoch, attempt, and reference values on both successful
and failed sends.

A targeted pass snapshots its requested reference before claiming. If the store
returns a lease for another reference, the dispatcher treats that as a store
contract failure, does not send or settle the mismatched lease, marks the claim
unavailable, and counts the claimed row as recoverable. Existing retry timing,
cancellation handling, counters, and queue wire format remain unchanged.

`packages/queue/test/outbox-lease-isolation.test.ts` covers a sender mutating
its argument, a store reusing a batch during a delayed send, and a mismatched
targeted claim. These tests prove the dispatcher's in-process value isolation;
they do not prove database transaction behavior or hosted queue durability.
