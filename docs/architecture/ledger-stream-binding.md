# Ledger stream binding

`collectLedgerMismatch` captures `tenantId`, `snapshotId`, `ledgerReader`, `sourceReader`, `previousHold`, and the resolved page and entry limits into local bindings before the first `await`. It validates both reader references, both identity strings, and both limits against those captured values before invoking either reader.

Both `collectStream` calls and the final `assessLedgerMismatch` call use the captured values. Mutating the caller's request object after page one—such as changing `snapshotId`, changing `tenantId`, or replacing `sourceReader`—cannot redirect the second stream to a different reader or relax identity matching. A replacement reader from another snapshot or tenant is never invoked and cannot clear an existing hold.

Existing page and entry bounds (default 100 pages and 50,000 entries per stream, capped at 500 pages and 100,000 entries), alert codes (`ledger_mismatch`, `ledger_unavailable`), and double-entry posting logic are unchanged. Any missing page, identity mismatch, cursor violation, thrown error, or rejected promise—including on the last source page—returns the sanitized `ledger_unavailable` decision with `hold: true`.

This is an offline contract over injected readers. It does not connect to a database or payment service, prove that a snapshot ID represents a common point in time, authorize a tenant, schedule reconciliation, persist or apply a hold, or deliver alerts. Those integration and live-system behaviors remain unproven and require separate work by the service owners.
