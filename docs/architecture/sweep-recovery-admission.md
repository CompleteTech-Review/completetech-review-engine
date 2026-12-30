# Open pull request sweep recovery admission

`createSweepRecoveryEnqueue` in `apps/worker/src/sweep-recovery-admission.ts` connects
the paged inventory coordinator in `createOpenPrSweep` to the single-head recovery
helper `recoverOpenPullRequestHead`, now exported from `@ctr/db`.

## Adapter contract

For each `(installation, head)` emitted by the sweep, the adapter:

1. Copies and freezes the five-part candidate identity: `tenantId`, `installationId`,
   `repositoryId`, `pullNumber`, and `headSha`.
2. Calls the injected `resolvePullRequest` lookup to map the numbered pull request to
   its internal `pullRequestId`.
3. Copies and freezes the returned row and requires exact agreement on all five
   identity fields plus a non-empty, unpadded `pullRequestId`.
4. Hands the frozen candidate identity to `recoverOpenPullRequestHead` with the
   injected `resolveSnapshot` and `admitOnce` ports.
5. Returns `'admitted'` or `'reused'` to `createOpenPrSweep`.

If the pull-request lookup returns `undefined`, returns an invalid `pullRequestId`, or
disagrees on any of the five identity fields, the adapter throws before calling
`resolveSnapshot` or `admitOnce`. If `recoverOpenPullRequestHead` returns
`'unresolved'` or `'snapshot-mismatch'`, the adapter throws so the sweep records the
item in `failed` rather than treating it as silently handled.

## Offline test coverage

`apps/worker/test/sweep-recovery-admission.test.ts` exercises the paged
`createOpenPrSweep` readers against a local atomic admission stand-in shared with a
simulated webhook caller. Both paths compute processing keys with
`reviewRunProcessingKey` from `@ctr/db`. The suite covers:

- Unresolved and mismatched pull-request lookups (no side effects).
- Mutation of caller-owned and lookup-owned objects across async boundaries.
- Unresolved and mismatched snapshots reported in `failed` while valid heads proceed.
- Both webhook-first and sweep-first arrival orders with one admission per snapshot.
- Repeated pages on a subsequent sweep (all reused) and one advanced head (new
  admission while unchanged heads remain reused).
- Isolation across tenants sharing repository ID, pull number, and head SHA.

## Remaining durable handoff requirement

This adapter connects the two existing offline halves only. It does not change
scheduling, live GitHub inventory, database schema, or workflow enqueueing.

Before production activation, an implementer and operator must supply:

- Authoritative, paginated installation, repository, and open-PR discovery with
  current installation access and draft checks.
- A crash-safe, atomic admission and durable workflow handoff shared with webhook
  processing. A run record alone does not prove that a workflow was enqueued.
- Production scheduling configuration and live end-to-end verification across
  concurrent workers.
