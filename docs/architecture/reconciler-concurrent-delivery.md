# Concurrent local reconciler outbox delivery

`apps/api/test/reconciler-concurrent-delivery.test.ts` verifies enqueue-once
behavior across two independent `LocalReconcilerOutbox` handles opened against
the same temporary SQLite file. Prior tests in
`apps/api/test/reconciler-local-outbox.test.ts` exercise sequential reopen
against a single handle at a time; these tests interleave overlapping calls to
`receiveReconcilerDeliveryLocally` using controlled promises.

## Interleaving tested

Each case opens two `LocalReconcilerOutbox` handles on one temporary SQLite
database file and pauses one valid delivery after its `INSERT OR IGNORE`
commits but before its acknowledgement returns to intake:

1. **First handle pauses, second confirms:** the first handle inserts
   `(appIdentity, deliveryId)` and pauses. While paused, the second handle
   rejects an invalid signature with zero port calls and then delivers the same
   valid event, receiving `{ kind: 'duplicate', attempts: 1 }`. When the first
   handle resumes with a lost acknowledgement, its retry observes the committed
   row and returns `{ kind: 'duplicate', attempts: 2 }`. Both handles and a
   freshly reopened handle see one pending intent with the original bytes and no
   dead letter.
2. **Reversed winner:** the second handle pauses after insert while the first
   rejects an event signed with the wrong key and confirms the duplicate in one
   attempt. The second handle resumes with a lost acknowledgement and completes
   as `{ kind: 'duplicate', attempts: 2 }`, leaving one pending intent and no
   dead letter across reopen.
3. **Cross-app isolation on a shared delivery ID:** while app A's valid delivery
   is paused after insert, invalid signatures for both apps are rejected with
   zero port calls, app B enqueues the same `deliveryId` with distinct bytes in
   one attempt, and duplicate confirmations for both apps preserve each app's
   original bytes. Reopening the file confirms exactly two pending intents and
   no dead letters.

Test cleanup closes all tracked handles in a `finally` block before removing
the temporary directory so handles and files are released on test failure.

## Local limits

- Because `node:sqlite` (`DatabaseSync`) runs synchronously inside a single Node
  process, the controlled promises interleave at the JavaScript `await` boundary
  after the SQLite statement commits rather than under multi-process OS lock
  contention.
- These tests do not use a network, drain or dispatch queued intents, change
  terminal dead-letter redelivery policy, or establish hosted queue, multi-host,
  crash-recovery, or live GitHub App delivery guarantees.
