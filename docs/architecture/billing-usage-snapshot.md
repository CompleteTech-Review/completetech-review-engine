# Billing usage snapshot export

`exportBillingUsageSnapshotCsv` is an offline server-side adapter around the existing
`exportBillingUsageCsv` validator and formatter. Its trusted source opens an already
attributed set of settled contributions for the requested tenant and returns a stable
snapshot identity and complete row count. Every page request carries that identity;
each response must repeat it. The adapter rejects malformed or repeated cursors, empty
intermediate pages, early termination, extra rows, and any final count mismatch.

The adapter first requires a verified billing-admin context with a tenant UUID, so a
denied request does not open the source. It buffers and verifies the complete snapshot
before invoking the existing exporter, and closes an opened source whether reading,
validation, or export succeeds or fails. A read or close failure returns `unavailable`
without CSV bytes. The exporter remains responsible for validating individual rows,
filtering the half-open settlement period, grouping, exact integer totals, sorting, and
CSV escaping.

The source is an integration seam. No ledger query, allocation policy, payment data,
authentication implementation, or public route is defined here. A production caller
must provide a trusted tenant-scoped snapshot source with a stable identity and correct
complete count; the adapter can check the contract but cannot prove the source's
underlying attribution or database isolation.
