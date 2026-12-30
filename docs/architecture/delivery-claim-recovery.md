# Delivery claim recovery across schedule replacement

The recovery test composes `startDeliverySchedule` with `createClaimAndRedrive`.
It uses an injected interval clock, confirmed attempt history, an atomic in-memory
claim store shared by successive schedule instances, and a recording metrics sink.
Both `review` and `planner` use the same numeric delivery ID; their history and
unresolved request identities remain scoped by app.

The first review send records its request identity before dispatch and then loses
the sender acknowledgment. The test stops that schedule and starts a replacement
against the same in-memory store. Later observations cannot send again while the request is
unresolved. Once matching confirmed failed-attempt evidence appears, the next
retry waits for the second exponential delay. A third confirmed failure triggers
the alert condition and the next bounded retry; metrics report each app separately.

This is offline evidence for scheduler and claim behavior. The store is an
in-memory test double, so the test does not prove database transaction durability,
cross-process locking, REST delivery, production worker replacement, or live
five-minute timing. Those guarantees require integration and production
verification outside this test.
