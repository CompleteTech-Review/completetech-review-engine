# Supersession receipt snapshot

Cancellation settlement verifies the adapter's reservation receipt before caching
or returning a `settled` result. Previously, `completeReceipt` inspected the
original adapter rows and `attempt` later copied those original rows again, so
changing getters or mutations triggered by later rows could cause the returned
data to differ from what was validated.

`snapshotReceipt` now captures the array length once, verifies each index is an
own property, reads the four `SupersededReservationResult` fields
(`reservationId`, `status`, `settlementId`, `action`) once per row, validates
those captured values, and pushes fresh plain objects into an owned snapshot
array. `attempt` returns and caches only that validated snapshot, and
`copyResult` hands out an isolated copy to every concurrent or subsequent
caller. Invalid, sparse, incomplete, or duplicate-identity receipts return
`{ kind: 'pending' }` without caching a settled result, so `retry` revalidates
after a bad receipt without executing model calls.

Empty valid receipts (`[]`), existing status semantics (`settled` requires
`status === 'settled'`; `already_closed` requires a string status other than
`'reserved'`), cancellation drain ordering, and database behavior are
unchanged.

## Input assumptions and limits

- Tests use injected adapters only; no live Postgres, Temporal, or provider test
  runs offline.
- Callers must still authenticate every binding, provide an authoritative
  post-drain verifier, and schedule durable retries across restarts.
- Extra properties on adapter rows are intentionally omitted from the snapshot.
- `already_closed` keeps its existing check (`typeof status === 'string'` and
  `status !== 'reserved'`); it does not enforce an allowlist of closed statuses.
- Validation and caching remain process-local and do not survive restarts.

See [supersession settlement](supersession-settlement.md) for the broader
orchestration boundary.
