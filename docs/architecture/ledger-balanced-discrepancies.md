# Balanced ledger discrepancy explanations

`explainLedgerBalancedDiscrepancies` accepts one tenant ID and complete ledger and source snapshots. It first requires every row to be scoped to that tenant and both snapshots to contain exactly balanced, well-formed two-leg movements. Missing, incomplete, mixed-tenant, malformed, duplicated, or unbalanced data returns `unavailable`; it is never presented as a valid comparison.

For valid snapshots, rows are grouped by movement key independent of input order. The result identifies movements present on only one side and reports account substitutions, reversed direction, and amount drift. A movement can retain both an account difference and amount drift. Units stay as exact `bigint` values. An unchanged pair yields `clean` with no discrepancies. Clean and mismatch classifications agree with `assessLedgerMismatch`; this helper does not change posting or hold behavior.

The explanation is only as reliable as the caller's completeness, scope, currency and source-provenance assertions. It does not establish that the snapshots cover the same time or business scope, infer missing movements from balances, authorize access, persist a reconciliation, or enforce a hold. It is internal to `@ctr/core` and is not exported from the package entry point.
