---
'@ctr/core': minor
---

Add an offline batch ledger reconciliation runner (`runLedgerReconciliation`) that delegates per-tenant assessments to `collectLedgerMismatch`, isolates tenant bindings and hold state, and reports `clean`, `mismatch`, `unavailable`, and `recording_failed` outcomes distinctly.
