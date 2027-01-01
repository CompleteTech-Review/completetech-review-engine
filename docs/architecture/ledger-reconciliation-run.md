# Ledger reconciliation run

`runLedgerReconciliation` runs offline ledger reconciliation across an explicitly supplied batch of tenants. It delegates each tenant's snapshot comparison to `collectLedgerMismatch` and passes the resulting decision to an injected asynchronous `recordResult` callback.

## Input validation and binding

Before invoking any reader or recorder, `runLedgerReconciliation` validates and captures:

- `recordResult` as a function.
- `maxTargets` as a safe integer from `1` to `1,000` (default `100`).
- `targets` as a dense array with length at most `maxTargets`.
- Each target's `tenantId` (non-empty string), `snapshotId` (non-empty string), `previousHold` (boolean), `ledgerReader` (function), and `sourceReader` (function).
- Unique `tenantId` values across the batch.
- Optional `limits` (`maxPagesPerStream`, `maxEntriesPerStream`).

Invalid batches, sparse arrays, duplicate tenant bindings, and out-of-range limits throw before any reader or recorder is called, so a refused batch has no side effects. Capturing bindings into local objects before the first `await` prevents caller mutation mid-run from redirecting later reads or loosening page limits.

## Result semantics

Tenants are processed sequentially and independently. A tenant's entries and `previousHold` value are never mixed with or carried into another tenant's assessment. Each outcome has a distinct `status`:

| Status             | Meaning                                                                                                                | Summary counter   |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | ----------------- |
| `clean`            | Assessment returned `observation: 'clean'` and `recordResult` resolved.                                                | `clean`           |
| `mismatch`         | Assessment returned `observation: 'mismatch'` (`hold: true`, `ledger_mismatch`) and `recordResult` resolved.           | `mismatch`        |
| `unavailable`      | Assessment returned `observation: 'unavailable'` (`hold: true`, `ledger_unavailable`) and `recordResult` resolved.     | `unavailable`     |
| `recording_failed` | `recordResult` threw or rejected. The original `decision` is preserved on the outcome, and the raw error is discarded. | `recordingFailed` |

A failed recording never increments `clean`, `mismatch`, or `unavailable`, and does not abort the rest of the batch. Callers may retry a failed target by passing the same `tenantId` and `snapshotId` binding to a subsequent call.

## Scope limits

This is an offline batch runner over injected readers and an injected recorder. It does not connect to a billing service, write ledger postings, persist or apply real holds, deliver alerts, authenticate tenants, or activate a scheduler. Those integrations remain separate work for the owning services.
