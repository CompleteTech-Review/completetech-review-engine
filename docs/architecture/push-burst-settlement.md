# Push burst and supersession settlement evidence

`apps/worker/test/push-burst-settlement.test.ts` joins the offline quiet-window
decisions (`observeSynchronize` and `releaseSynchronize`) with the process-local
supersession settlement coordinator (`createSupersessionSettlement`).

It uses explicit logical timestamps at the existing 90,000 ms default quiet
period, controlled deferred promises, and a fake `{ verify, settle }` adapter
matching `apps/worker/test/supersession-settlement.test.ts`. No debounce timing,
ledger rules, database adapters, or live providers are modified or contacted.

## Scenarios verified offline

- **Burst collapsing and ordering:** Duplicate and out-of-order synchronize
  observations for PR #1 do not move the quiet-window deadline or release an older
  head. A conflicting head at an existing ordering marker throws without
  mutating state. Only the latest timer at or after its deadline releases one
  synthetic head (`sha-3`).
- **Drain-before-verification:** The superseded run's `AbortSignal` fires when
  `supersede` is called after the quiet-window release, while the newly released
  head and an unrelated PR remain unaborted. Neither `verify` nor `settle` is
  called until the superseded run's deferred call resolves, and its late result
  is discarded.
- **Inconclusive verification and retry:** An `unknown` confirmation outcome and
  an incomplete `usageComplete: false` confirmation both return `pending`
  without calling `settle`. Subsequent `retry` calls (including concurrent
  retries, which coalesce) revalidate and invoke `settle` once for the matching
  tenant, run ID, head SHA, and reservation.
- **Cross-PR isolation:** An interleaved PR #2 has its own scope and schedule,
  rejects cross-scope observations and timers, completes normally with accepted
  output, and is never passed to `verify` or `settle`.

## Process-local boundary

This evidence is strictly process-local and offline. It does not prove:

- Authenticated, durably ordered webhook ingress or crash-safe timer recovery.
- Cross-process cancellation of in-flight model provider requests.
- Real database locking, transactional reservation settlement, or ledger posting.
- Live GitHub or model-provider behavior under concurrent pushes.

Those end-to-end guarantees remain owned by the ingress, worker, ledger, and
publisher integrations described in
[synchronize quiet window](synchronize-quiet-window.md) and
[supersession settlement composition](supersession-settlement.md).
