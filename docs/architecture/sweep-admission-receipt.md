# Open pull request sweep admission receipt validation

`createSweepRecoveryEnqueue` in `apps/worker/src/sweep-recovery-admission.ts` now
validates the captured outcome returned by `recoverOpenPullRequestHead` before
reporting `'admitted'` or `'reused'` to `createOpenPrSweep`.

## Receipt contract

When `recoverOpenPullRequestHead` resolves, the adapter:

1. Rejects non-object and array outcomes.
2. Reads `status` once.
3. For `'admitted'` or `'reused'`, reads `runId` once into a frozen receipt object
   and requires a non-empty, unpadded string (`typeof value === 'string' && value.length > 0 && value.trim() === value`). Opaque identifier formats are
   preserved without imposing a UUID or prefix constraint.
4. For `'unresolved'` or `'snapshot-mismatch'`, throws
   `Open PR head recovery failed: <status>`, preserving existing recovery failures.
5. For any other status or invalid `runId`, throws
   `Open PR head recovery failed: invalid receipt` without echoing raw identifiers,
   statuses, or exception text.

## Failure visibility and recovery

In `createOpenPrSweep`, a thrown receipt error increments `SweepResult.failed` and
allows later heads in the same sweep to proceed. If an admission commits durably
but its reply is lost or corrupt, the next sweep retries the head and recovers
through a valid `'reused'` receipt without a second enqueue in the shared store.

When reported through `createSweepReporter` from `@ctr/observability`, sweeps
with failed receipts emit `{ evidence: 'incomplete', missedPullRequests: null, twoPositiveEligible: null }`, and complete recovery sweeps emit numeric counts
only. Metrics never include raw identifiers or exception text.

## Offline test coverage

`apps/worker/test/sweep-admission-receipt.test.ts` exercises
`createSweepRecoveryEnqueue` through `createOpenPrSweep` for:

- Valid opaque run IDs for `'admitted'` and `'reused'`.
- Missing, empty, blank, padded, and wrong-type `runId` values.
- Malformed outcomes (non-objects, arrays, missing, padded, and unknown statuses).
- Single-read capture of getter-backed `status` and `runId` properties.
- Committed admission with a lost reply or corrupt receipt, followed by a clean
  `'reused'` recovery without a second enqueue in the shared test store.
- Metric emission through `createSweepReporter` confirming no raw identifiers or
  exceptions appear.

## Unchanged boundaries

Scheduling, `recoverOpenPullRequestHead`, database schema, and durable admission
and workflow-enqueue authority are unchanged. Live inventory, crash-safe durable
handoff, and production scheduling verification remain open outside this change.
