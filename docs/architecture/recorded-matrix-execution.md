# Offline recorded matrix execution

The internal `executeRecordedMatrix(input, database, signal?)` operation in
`@ctr/evaluation` accepts the [matrix preflight input](../evaluation/recorded-matrix-preflight.md)
and a caller-owned tenant database. The caller must authorize the tenant and
trust the corpus, run inventory, runtime provenance and recordings. A receipt
has no tenant ID. Tenant isolation depends on this binding and the tenant store.

## Execution and reporting

Preflight validates all 1–32 cells before the first store claim. If any recording
fails, the operation rejects with the preflight error and writes nothing. After
preflight, only the owned snapshots are used. The operation awaits
[`runRecordedEvaluation`](recorded-evaluation-storage.md) for each run in
`expectedRuns` order, forwarding the signal and checking cancellation before
each dispatch. Synchronous preflight and scoring cannot be interrupted mid-call.

Each receipt must match the requested run ID, corpus digest, case pins, runtime
provenance, configuration digest and absence of a baseline. For completed runs, each case
must also match its recorded result and publication digest and elapsed time. The
[grouped report](../evaluation/grouped-receipt-report.md) validates each receipt
against the configuration pinned by preflight before the next run starts.
Distinct run IDs count separately even when their configurations match.

- `complete` means every cell returned a verified terminal receipt. The result
  contains those receipts in inventory order and the grouped report. Failed,
  cancelled, timed-out and incomplete runs appear in `incompleteRuns` and
  contribute no completed metrics.
- `interrupted` returns the first run ID without a verified receipt, the runtime
  reason or `invalid_receipt`, the verified receipts so far and a null report.
  No later cell starts. An interruption can occur after a commit if its response
  was lost or cancellation raced the response.

## Recovery and limits

Each run commits independently. Retry the entire unchanged inventory with the
same run IDs and a fresh signal. The store replays terminal receipts, including
non-success outcomes. A busy claim may require waiting for lease expiry.
Changed evidence on a completed replay can cause a conflict. To roll back,
stop calling the operation and retain the existing evaluation rows.

The synthetic tests exercise scoring and a tenant-keyed in-memory store.
They do not verify PostgreSQL transactions, row-level security or lease expiry.
Recorded agent, preset and model versions are caller assertions. This operation
executes no providers, changes no CLI or schema, and leaves cost per PR and time
to first review unmeasured.
