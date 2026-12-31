# Outbox defer acknowledgement loss across dispatcher restart

`packages/queue/test/outbox-defer-ack-restart.test.ts` covers the failure window
where `OutboxDispatcher` calls `store.defer` after a failed or uncertain queue
send and receives a thrown error from the store. The dispatcher cannot tell
whether the store committed the retry deadline before the acknowledgement was
lost, so both cases produce the same pass counters (`claimed: 1, recoverable: 1`)
and emit a `defer`/`unavailable` diagnostic event with reason `store`.

The test drives separate `OutboxDispatcher` instances against one stateful
in-memory store with a controlled clock and a queue double that accepts and
records only opaque `{ version, id }` references. The configuration intentionally
sets `leaseMs` (`5_000`) shorter than `initialRetryMs` (`10_000`) and caps
backoff at `maxRetryMs` (`25_000`) so that committed deferral deadlines remain
distinguishable from lease expiry.

Three scenarios are verified:

1. **Throw after defer commits**: The store updates `nextAttemptAt` and clears
   the lease owner before throwing. After restarting the dispatcher against the
   retained state, the primary reference is still unclaimable at the original
   lease expiry (`5_000`) and just before the deadline (`9_999`), while a
   sibling reference is claimed, sent, and confirmed independently. At
   `10_000`, the restarted dispatcher reclaims the primary reference with
   `attempt: 2`, a new owner, and `epoch: '2'`, confirms it, and rejects the
   stale lease from attempt 1.
2. **Throw before defer commits**: The store throws without updating
   `nextAttemptAt` or clearing the owner. Before lease expiry (`4_999`), the
   primary reference remains held by the previous lease while the sibling
   reference still progresses. At lease expiry (`5_000`), the restarted
   dispatcher reclaims the primary reference immediately without waiting for
   `initialRetryMs`, advances to `attempt: 2` and `epoch: '2'`, and confirms
   it.
3. **Capped delay with lost defer acknowledgement**: Repeated send failures
   produce delays of `10_000`, `20_000`, and `25_000` (capped at `maxRetryMs`).
   Losing the acknowledgement after commit on attempt 3 still preserves the
   `55_000` deadline across a dispatcher restart; attempt 4 reclaims at
   `55_000` with `epoch: '4'` and confirms cleanly.

Across passes, the tests assert every `OutboxDispatchResult` counter and verify
multiple sends of the same opaque reference rather than assuming exactly-once
delivery. They exercise the dispatcher's in-process interaction with the
modeled store contract only; they do not prove database transactions, durable
storage, process or host restart recovery, hosted queue persistence, or
dead-letter alerting.
