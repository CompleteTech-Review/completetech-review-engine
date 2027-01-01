# Delivery alert replay across worker restart

The replay suite in `apps/worker/test/delivery-alert-restart-replay.test.ts`
composes `startDeliverySchedule` with `createClaimAndRedrive`, fake five-minute
intervals, a shared atomic in-memory claim store, and a recording sender. No
external alert destination is called.

Both `review` and `planner` share the same numeric delivery ID (`731`). Each
app keeps its own attempt history, unresolved request identities, and metric
samples.

## Verified behavior

- Stopping the first schedule after an ambiguous `review` send (lost
  acknowledgment after recording the unresolved request identity) and starting
  a replacement schedule against the same store prevents the next tick from
  sending again for either app while its request stays unresolved.
- Three distinct confirmed failures still reach `notifyAlert` with the
  app-scoped identity and deduplicated failure count, including while a send
  remains unresolved.
- Duplicate attempt rows and repeated listing rows for the same `(app, id)`
  cannot inflate `observed_failures`, `alert_conditions`, or callback calls
  within a sweep.
- Two distinct confirmed failures do not alert across restart; the alert fires
  once the third distinct failure is confirmed.
- Rejecting `notifyAlert` on one tick is swallowed by the sweep: it does not
  prevent claim handling, the other app's sweep, metric recording, or later
  ticks. Because the sweep has no durable cross-sweep notification
  deduplication, `notifyAlert` is invoked again on each later sweep while the
  three-failure condition remains true.
- Separate metric samples are recorded for `review` and `planner` without
  embedding the numeric delivery ID.

## Limits

This is an offline test-double replay. The claim store is in memory, the clock
uses fake timers, and `notifyAlert` is a local recording callback. It does not
prove database transaction durability, cross-process locking, live five-minute
scheduling, REST redelivery transport, or durable external alert delivery and
deduplication. Production scheduling and external alert wiring remain separate
work.
