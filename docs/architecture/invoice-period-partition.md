# Invoice period partitioning

`invoicePeriodUsagePartitions` applies the existing `invoicePeriodUsage` calculation to a caller supplied sequence of periods over one complete snapshot. The caller must already have authorized that snapshot for the tenant and account and establish that its records are complete. The helper is offline and does not load records or establish authorization.

Periods must be nonempty, valid UTC millisecond ranges ordered chronologically and exactly contiguous. Each uses the existing half-open convention: start inclusive and end exclusive. A record at a shared boundary belongs to the next period. Empty periods are returned with zero totals. The required `outOfWindow` choice either ignores valid observations outside the full range or rejects them.

The existing usage, open reservation and quote totals remain separate. Closed reservations contribute nothing. Record identities are checked across the entire snapshot before partitioning: identical replays count once, while records with the same kind and ID but conflicting timestamps, units or reservation status fail even if their timestamps would place them in different periods. Scope and record validation use the existing single-period contract. Bigint arithmetic is preserved without conversion.

This helper does not choose calendar boundaries, issue invoices, persist changes or initiate payments. It does not prove snapshot completeness, source authenticity or authorization; its caller owns those guarantees.
