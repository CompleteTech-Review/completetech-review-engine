# Subscription inventory reconciliation

`reconcileStripeSubscriptionInventory` accepts a caller supplied
`SubscriptionInventorySource` of already attributed `LocalSubscriptionState` rows.
The source is responsible for authenticating and authorizing its query and for
reading a consistent snapshot. Each page carries the same nonempty `snapshotId`,
an array of rows, a `nextCursor` and a completeness flag. A terminal page has a
null cursor and must assert completeness; pages with another cursor must not
claim the inventory is complete.

The reader caps the scan at 1,000 pages and 100,000 rows, rejects repeated
cursors and changed snapshot identity, and observes cancellation throughout the
read. It retains every row, including repeated processor IDs across pages. Only
after a complete snapshot has been collected does it invoke
`reconcileStripeSubscriptions`, which validates every local row before any
processor lookup or sink write. Duplicate claims therefore reach the existing
reconciler together and can be recorded as ambiguous. The Stripe client remains
read only and can be constructed with an injected fetch implementation.

Reconciliation results are keyed by run ID and processor subscription ID. An
identical rerun replays an existing outcome; changed local state under the same
run ID is refused by the sink as a conflict. Callers must use a new run ID for
a changed snapshot.

This reader does not establish real tenant attribution, query the restricted
database, or enable ingestion. A trusted local inventory adapter and reviewed
tenant scoped database access remain unresolved. It does not change webhook
projections, scheduling, entitlement decisions or billing effects. Tests use
synthetic pages and processor responses; they do not prove a production source
snapshot or live Stripe access.
