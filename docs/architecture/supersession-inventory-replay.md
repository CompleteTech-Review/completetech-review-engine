# Supersession inventory replay

`createSynchronizeCancelReplay` normalizes repeated inventory observations for a
stale run before selection and before crossing the cancellation boundary.

## Normalization and conflict refusal

For entries in the released PR scope whose `ModelCallRun` fields match their
associated `SynchronizeObservation`, the adapter keys each entry by the complete
run binding (`tenantId`, `repositoryId`, `pullNumber`, `runId`, `headSha`):

- Exact repeats with the same complete run binding and identical synchronize
  observation (`tenant`, `repository`, `pullRequest`, `order`, `head`) collapse
  to a single entry in first-seen order.
- Conflicting order evidence for the same run binding causes `replay` to throw
  before starting any cancellations, verification, or settlement calls, because
  conflicting order values can place the run on either side of the release.
- Distinct runs sharing the same `headSha` keep separate `runId` keys and are
  all preserved.
- Runs belonging to other pull requests, tenants, or repositories, and runs at
  or after the released order or on the current head, are excluded.
- Entries whose run fields do not match their observation fields are ignored.

After normalization and selection, each applicable run is dispatched once to
`createSupersessionSettlement`, producing one `selected` entry, one `results`
entry, and (when verification or settlement cannot complete) one `pending` entry
per applicable run. Retrying after a pending drain preserves settled results and
avoids duplicate reservation releases within the process.

## In-process limits

This adapter is process-local and operates only on caller-supplied, already
authenticated inventory and release evidence. It does not discover inventory,
schedule timers or retries, persist state across restarts, coordinate
cancellation across workers, call live model or GitHub providers, or write
reservation releases to a ledger database. Durable scheduling, ledger writes,
cross-process cancellation, and live provider integration remain outside this
module.
