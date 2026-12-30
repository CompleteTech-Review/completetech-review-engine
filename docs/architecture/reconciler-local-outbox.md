# Local planning reconciler outbox

`apps/api/src/reconciler-local-outbox.ts` provides an offline SQLite stand-in for
`ReconcilerEnqueueOncePort`. It uses the repository's Node `node:sqlite`
convention and stores the exact verified request bytes in a strict table whose
primary key is `(app_identity, delivery_id)`. SQLite's single `INSERT OR IGNORE`
statement makes insertion and deduplication one atomic operation. A second table
stores exhausted deliveries under the same scoped identity; repeated terminal
delivery cannot add another dead-letter row.

`receiveReconcilerDeliveryLocally` calls the existing intake function, so the
existing signature verification and bounded retry behavior remain authoritative.
Invalid signatures do not reach either table. If an enqueue commit succeeds but
its acknowledgement is lost, retry sees the existing identity and returns
`duplicate`; it does not create another pending intent. An exhausted delivery is
recorded only after intake returns `dead-letter`. SQLite failures are surfaced as
`ReconcilerPersistenceError`, including when retry exhaustion follows a failed
SQLite write.

The outbox is local development and recovery evidence only. It does not dispatch
intents, provide a hosted queue, coordinate multiple machines, or guarantee
survival of disk loss, corruption, filesystem failure, or operator deletion. The
pending table has no automated drain or replay procedure. An operator must preserve
the database file and inspect/reconcile pending and dead-letter rows manually;
there is no automatic replay or dead-letter redrive. This does not change intake,
production routes, credentials, shared schema, or the real queue.

`apps/api/test/reconciler-local-outbox.test.ts` uses synthetic signed bytes and a
temporary on-disk database. It covers reopen, acknowledgement loss after commit,
app isolation, signature refusal with no rows, retry exhaustion, repeated terminal
delivery, and explicit persistence failure. These tests do not establish production
queue, host-restart, or live GitHub App behavior.
