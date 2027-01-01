# Local planning reconciler outbox

`apps/api/src/reconciler-local-outbox.ts` provides an offline SQLite stand-in for
`ReconcilerEnqueueOncePort`. It stores exact verified request bytes under the scoped
primary key `(app_identity, delivery_id)`. SQLite's unique insert makes intake
deduplication atomic. Existing databases are upgraded additively with attempt and
drain state columns; existing identities and bytes remain intact.

`receiveReconcilerDeliveryLocally` calls the normal intake function, preserving
signature verification and bounded retry behavior. Invalid signatures do not reach
either table. `drainLocalReconcilerOutbox` is explicitly invoked with an injected
enqueue-once destination, a row limit, and a maximum total attempt count. It forwards
the stored bytes with their original app and delivery identity. Claims and progress
are persisted; another drainer skips a live claim. A failed call returns the intent
to pending until the attempt limit, when the intent state and dead-letter record are
committed in one SQLite transaction. A successful call marks the intent complete but
retains its unique row, so a later delivery cannot recreate pending work.

The destination must provide durable idempotency for `(appIdentity, deliveryId)` and
return `enqueued` or `duplicate` only after that scoped identity is committed. This is
required because the destination may commit and lose its acknowledgement; the drain
then retries with the same identity and bytes. The local outbox cannot itself make a
remote side effect atomic with its SQLite state. Expired claims can be retried after
a process interruption, also with the same destination identity.

The outbox and drain are local development and recovery evidence only. They do not
provide automatic redrive, a hosted queue, production registration, coordination
across machines, or guaranteed survival of disk loss, corruption, filesystem failure,
or operator deletion. Dead letters require a separately authorized recovery process.

`apps/api/test/reconciler-local-drain.test.ts` covers retry across reopen, lost
downstream acknowledgements, concurrent drainers, completed identity retention,
app isolation, and terminal exhaustion. These tests use signed synthetic bytes and
temporary SQLite files; they do not establish production queue or live GitHub App
behavior.
