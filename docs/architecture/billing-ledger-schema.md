# Billing ledger schema

Migration 0052 completes the four persistence entities named in #308:

| Entity            | Table                   | Meaning                                                                                 |
| ----------------- | ----------------------- | --------------------------------------------------------------------------------------- |
| UsageEvent        | `usage_events`          | Measured usage against an admitted reservation                                          |
| CostReservation   | `usage_reservations`    | An account's reserved units and monetary budget                                         |
| ReviewUnitQuote   | `review_unit_quotes`    | A retained estimate, formula version and optional review run                            |
| CreditLedgerEntry | `credit_ledger_entries` | A signed review-unit change recorded for an account, optionally linked to a reservation |

The quote can exist before a run. Entries and quotes require a tenant-scoped idempotency key containing a non-POSIX-whitespace character and at most 512 UTF-8 bytes; a duplicate insert raises a uniqueness error, leaving callers responsible for checking the retained payload before treating a retry as equivalent. Account and optional run or reservation references are tenant-bound; a linked reservation must also belong to the entry's account. Usage events and reservations retain their existing tenant-scoped keys and admission semantics. Settlements are distinct immutable, one-per-reservation records, not credit ledger entries.

Both new tables reject SQL UPDATE, DELETE and TRUNCATE, including cascading deletion, and use forced tenant row security with permissive and restrictive tenant policies. Down migration locks both tables and refuses to discard any retained row across tenants. The migration does not backfill invented quotes or credits. Recording a credit entry does not update `usage_ledger_accounts`, provide a posting API, or implement refunds and reconciliation; those require a separately designed transactional integration. Storage of a quote does not implement the quote formula or customer-facing quote flow.
