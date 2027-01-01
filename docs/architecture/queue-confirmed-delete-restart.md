# Confirmed queue delete response loss across worker restarts

The consumer persists confirmation of the exact Temporal execution before it
deletes a queue receipt. A delete response can be lost after the broker applied
the delete, or before it applied the delete. The worker cannot infer which
outcome occurred from the response alone.

`apps/worker/test/queue-confirmed-delete-restart.test.ts` uses a deterministic
visibility clock, a persistent in-memory handoff store, and a fresh orchestrator
for each poll. Reference one has a confirmed start and its first delete is
applied before the response is lost. Once visibility has elapsed, the next poll
is empty. Reference two is independent: its first delete is not applied, so its
redelivery carries a rotated receipt. Replay finds and reconfirms the existing
Temporal execution, then acknowledges only that current receipt. The test checks
call order, two total starts for two references, one replay history lookup, and
no second start for the redelivered reference.

This offline port-level proof covers the worker's behavior for both possible
delete outcomes and guards against confirmation state leaking between
references. It does not exercise a broker, prove queue durability or receipt
semantics in a hosted service, or establish live Temporal behavior.
