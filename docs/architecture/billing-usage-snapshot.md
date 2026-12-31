# Billing usage snapshot export

`exportBillingUsageSnapshotCsv` is an offline server-side adapter around the existing
`exportBillingUsageCsv` validator and formatter. Its trusted source opens an already
attributed set of settled contributions for the requested tenant and returns a stable
snapshot identity and complete row count. Every page request carries that identity;
each response must repeat it. The adapter rejects malformed or repeated cursors, empty
intermediate pages, early termination, extra rows, and any final count mismatch.

The adapter checks the verified billing-admin grant and tenant UUID before opening
the source. It captures that context and both period boundaries before calling
`open`, then captures the snapshot identity and count before the first page read.
Later changes to the caller's objects or the open handle cannot redirect the export
or change the expected count.

A reader may reuse its row buffer on the next page read. Each row must describe one
contribution when the adapter receives the page. Before requesting another page, the
adapter copies only `id`, `tenantId`, `repository`, `preset`, `units` and `settledAt`
from each row, reading each field once. It verifies the complete snapshot before
passing the copies to the [CSV exporter](billing-usage-csv.md). The exporter also
reads each field once from direct readers and uses those values for validation,
duplicate detection by contribution ID, filtering on `[from, to)`, grouping and
exact integer totals. It validates rows outside the period too.

The adapter closes an opened source on success and failure. A read, validation or
close failure returns `unavailable` without CSV bytes, even if formatting finished
before the failure.

The source is an integration seam. No ledger query, allocation policy, payment data,
authentication implementation, or public route is defined here. A production caller
must provide a trusted tenant-scoped snapshot source with a stable identity and correct
complete count; the adapter can check the contract but cannot prove the source's
underlying attribution or database isolation.
