# Concurrent idempotency for installation lifecycle deliveries

`packages/db/test/installation-delivery-contention.test.ts` uses the disposable
PostgreSQL fixture and two independent installation control stores. For both a
suspension and its reactivation, the test releases two calls together with the same
delivery UUID, observation and captured revision. PostgreSQL serializes the calls:
one returns `applied`, and the other returns `replayed` with the same revision and
state. The test checks the durable receipt count and the final lifecycle row.

After reactivation commits, the test retries the original suspension delivery with
its older captured revision. The stored receipt is returned as the original
suspended result, while the current binding remains active at the newer revision.
This documents and exercises per installation delivery UUID idempotency under
concurrent duplicate submissions, immutable replay results, and protection of newer
state from an older replay. It does not cover initial binding, routing authority,
schema behavior or GitHub delivery.
