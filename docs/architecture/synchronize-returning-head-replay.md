# Synchronize returning-head replay

`apps/worker/test/synchronize-returning-head-replay.test.ts` exercises an
`A -> B -> A` synchronize sequence through `SynchronizeRecoveryCoordinator`,
`createSynchronizeCancelReplay`, and `createSupersessionSettlement` using a
controlled clock, an in-memory transactional store, and a local reservation
ledger adapter.

## What is verified

- **Debounce and restart order:** Observing `A` (order 1), `B` (order 2), and
  `A` (order 3) on `tenant-a/repo-a#42` with a configurable quiet window
  (`DEFAULT_SYNCHRONIZE_QUIET_MS`, 90,000 ms) advances the deadline to the
  latest order. A late out-of-order delivery of `B` does not change state or
  deadline. A new coordinator instantiated after restart recovers only the
  latest pending state per PR scope; stale timers and premature firings return
  `undefined`, and repeating the winning timer release emits nothing and keeps
  one intent.
- **Scope and head selection:** The trusted inventory contains separate runs
  for both occurrences of `A` (`run-a-1` at order 1, `run-a-2` at order 3), a
  stale `B` reservation (`run-b-2` at order 2), and another repository with the
  same tenant and pull number (`tenant-a/repo-b#42`, `run-other-repo` at
  order 1, head `sha-b`). Replaying the released order 3 `A` selects only
  `run-b-2` because selection requires the same PR scope, strictly older order,
  and a different head. When a later head `C` (order 4) supersedes the PR,
  both occurrences of `A` and `B` are selected while `repo-b#42` stays excluded.
- **Delayed callback drain and idempotent settlement:** When replay begins,
  only `run-b-2`'s `AbortSignal` is aborted while both `A` runs and
  `repo-b#42` stay active. Verification and settlement wait until the delayed
  callback from `B` finishes, and its late completion is returned as
  `discarded`. Replaying the same release or superseding later with `C` reuses
  `run-b-2`'s cached settled result so its reservation is settled only once.
- **Cancellation acknowledgement independent of ledger success:** When the
  verifier confirms cancellation, staleness, and complete usage but the local
  ledger throws, cancellation acknowledgement is still recorded and the delayed
  callback is discarded while settlement remains `pending` and no dispatch is
  enabled. Once the ledger recovers, `retry` settles the reservation once.
  Unconfirmed cancellations (`outcome: 'unknown'`) and incomplete usage
  (`usageComplete: false`) leave `run-b-2` pending without calling the ledger.

## Limits of this local evidence

- **No durable database or Temporal runtime:** The recovery store and
  reservation ledger are process-local in-memory fakes; PostgreSQL row locking,
  durable retries across restarts, and Temporal workflow timers are not tested.
- **Trusted inputs only:** Inventory entries, released observations, and
  verifier confirmations are supplied directly in-memory without webhook
  signature authentication, authorization checks, or live provider APIs.
- **No dispatch or cross-process cancellation:** Dispatch remains disabled
  (the coordinator only records intents), and aborting `AbortController`
  signals does not prove cancellation of remote or cross-process model calls.
- **Process-local deduplication:** Caching of settled results inside
  `createSupersessionSettlement` protects only one process instance; durability
  and idempotency across crashes depend on the real ledger implementation.
