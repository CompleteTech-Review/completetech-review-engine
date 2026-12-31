# Outbox recovery after a mixed batch pass

`packages/queue/test/outbox-mixed-restart-pass.test.ts` puts three references in
one bounded dispatcher pass against one shared, fenced in-memory store. The pass
confirms one sibling, records a failed send with a 3,000 ms retry due time, and
leaves a third successful send waiting for confirmation. The test advances the
store clock to the held lease expiry, then a replacement dispatcher reclaims that
reference with a new epoch and confirms it. The old confirmation is released last
and is counted stale; its old lease cannot defer the replacement's lease.

The test checks each reference's attempt count and due time, exact dispatch result
counters, the absence of a reclaim for the confirmed sibling, and reuse of the
same opaque reference when an uncertain send is retried. The failed reference
remains unavailable just before its due time, is reclaimed at the due time, and
confirms successfully. A follow-up pass sees no work, showing the replacement
worker slot was released after its prior pass.

The shared store models only the claim, retry, confirmation, and owner/epoch/expiry
fencing rules needed to order this scenario. Controlled promises provide the
restart boundary without real timers. This is an offline interaction test: it
does not prove database transaction isolation, durable state across an actual
process or host restart, hosted queue persistence, or exactly-once delivery.
Delivery remains at-least-once; an uncertain queue send may be repeated using the
same opaque reference. Production recovery and durability need evidence from the
real store, queue, and deployment.
