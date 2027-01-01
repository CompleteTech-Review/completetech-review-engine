# Queue outbox-to-consumer failure window

`OutboxDispatcher` provides at-least-once delivery from the outbox to the queue.
When a queue send is accepted but its reply is lost, the dispatcher treats the
send as uncertain and schedules a retry. Before that retry confirms the outbox
row, the consumer can already receive the first encoded reference from the queue.

`apps/worker/test/queue-outbox-consumer-loss.test.ts` joins `OutboxDispatcher`
from `@ctr/queue` to `createQueueOrchestrator` through a single in-memory queue
fixture, using the real `encodeReference` / `decodeReference` helpers, a shared
recording outbox and handoff store, and `createTemporalHandoffClient` over an
in-memory Temporal protocol stand-in.

## Scenarios exercised

1. **Lost send reply, premature delivery, and duplicate retry:**
   - The first `dispatchOnce` enqueues the encoded reference and fails with
     `QueueError('send', 'unknown', 'transport')`, leaving the outbox row
     unconfirmed and deferred.
   - `pollOnce` receives `receipt-1` before outbox confirmation; the store
     reports `not_queued`, so the worker extends visibility and returns
     `{ kind: 'deferred', reason: 'ingress_confirmation_pending' }` with no
     admission, Temporal start, or deletion.
   - After the retry delay, `dispatchOnce` enqueues a duplicate copy of the same
     encoded reference and commits outbox confirmation.
   - The next `pollOnce` receives the redelivered message with `receipt-2`,
     admits and prepares the handoff, starts one logical execution on the
     Temporal stand-in, confirms `started` persistence, and only then deletes
     `receipt-2`.
   - The duplicate message arrives with `receipt-3`, replays the confirmed
     handoff without calling admission or starting Temporal again, and deletes
     `receipt-3`.
   - Observed transport counts (`sendAttempts: 2`, `lostSendReplies: 1`,
     `receiveAttempts: 4`, `visibilityChanges: 1`, `deleteAttempts: 2`) are
     asserted separately from review effects (`admissionCalls: 1`,
     `prepareCalls: 1`, `temporalStartCalls: 1`, `acceptedExecutions.size: 1`).

2. **Confirmation unavailable throughout:**
   - `outboxStore.confirm` throws on every attempt while sends succeed at the
     transport layer.
   - Each consumer poll sees `not_queued`, extends visibility, and returns
     `{ kind: 'deferred', reason: 'ingress_confirmation_pending' }`.
   - No message is deleted, no handoff is created, and no admission or Temporal
     start occurs. The outcome remains incomplete.

3. **Handoff persistence failure after Temporal accepts start:**
   - `confirmStarted` fails after `temporal.start` accepts the execution.
   - The consumer returns `{ kind: 'unavailable', reason: 'handoff_failed' }`,
     keeps the handoff in `starting`, and does not delete the message.
   - After visibility expiry, a subsequent poll finds and confirms the existing
     execution without issuing a second start and deletes the new receipt.

## Limits

This test runs entirely offline against in-memory fixtures and a Temporal
protocol stand-in. It does not use a live queue (SQS), a real Temporal server,
or billing systems, and it makes no claims about actual debit execution,
deployed broker durability, or PostgreSQL transactional locking.
