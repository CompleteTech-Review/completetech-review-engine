# Delivery status replay fixture

`InMemoryDeliveryStatusFixture` is an offline sink for testing the idempotent
recording contract used by `observeDeliveries`. It keys observations by app and
numeric delivery ID, retains only app, ID, delivery time, status code and
redelivery flag, and returns copies from its read helpers. Replaying the same
projected values is a no-op. A different observation for an existing key throws,
so `observeDeliveries` counts the write as a sink failure and the earlier evidence
remains available for inspection.

This fixture is process-local test support. It does not persist between processes,
resolve a trusted tenant, count attempts, establish ordering, coordinate concurrent
writers, or connect a production sink. The tenant-scoped reconciliation table and
authorized durable recording remain separate work.
