# Offline ledger movement commit

`commitLedgerMovement` composes the existing balanced posting and exact replay
comparison helpers with an injected `LedgerMovementStore`. The store contract
must atomically insert both legs for a `(tenantId, key)` scope or return the
complete retained pair. The operation snapshots the requested movement before
calling storage, validates its input, and accepts a retained pair only when both
legs match tenant, key, account direction and exact bigint units. Partial pairs,
changed amounts, reversed accounts and scope mismatches are rejected.

The focused test uses a local transactional stand-in to exercise concurrent
submissions, failure before commit and a lost acknowledgement after commit. It
reconciles the stored snapshot with `reconcileLedgerPostings` and checks exact
per-account bigint totals. A retry after a lost acknowledgement returns the
retained pair as a replay. This is an offline core contract: it has no database
adapter, real balance, processor call or additional monetary rule. A production
store must implement atomic pair insertion and serialization for the tenant and
movement key; its durability and live behavior remain unproven here.
