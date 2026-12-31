# Draft conversion cancellation across a worker restart

When a pull request is converted to draft, the worker reads the current set of
earlier workflow handoffs for that pull request. It first validates the entire
set against the delivery and configured tenant and Temporal queues. For a
`started` handoff it verifies the exact run's history before requesting
cancellation. For a `starting` handoff it finds the workflow by its persisted
workflow ID, verifies the start proof, and commits the actual Temporal run ID
before it can request cancellation. A terminal cancellation is already
accounted for. A missing or unavailable history, failed request, or mismatched
proof keeps the queue receipt for retry. The conversion receipt is deleted only
after every current target is accounted for; a superseded conversion has no
targets and can be deleted directly.

`apps/worker/test/draft-cancellation-restart.test.ts` drives `pollOnce` with a
stateful fake queue, store, and Temporal protocol port. Its first delivery has
two prior heads: one already started and one whose start confirmation is
pending. The observed first-attempt call sequence is:

1. Receive `receipt-1`.
2. Read history for the started head and request its cancellation; the fake
   service records the cancellation and makes that execution terminal.
3. Read history for the pending head; history is unavailable, so processing
   stops without deleting the receipt.

A new poller and Temporal client then receive `receipt-2` over the retained
state. The started head's history proves terminal cancellation. The pending
head's history proves the exact workflow ID, input digest, task queue and run
ID. Since the store has no terminal outcome recorded for that run,
`confirmStarted` returns `pending`. The worker verifies the pinned execution and
requests its cancellation before deleting `receipt-2`; the fake Temporal
service records the pending execution as cancelled. Neither attempt starts new
work or admits a review. A separate case verifies that a superseded conversion
reads no Temporal history, requests no cancellation and deletes its current
receipt.

This deterministic test covers worker and adapter behavior at their ports. It
does not establish hosted queue redelivery, database locking, deployed Temporal
retention or RPC behavior, alert delivery, or runtime activation.
