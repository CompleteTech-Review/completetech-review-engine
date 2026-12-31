# Sweep recovery and commit snapshot key parity

`packages/db/test/sweep-snapshot-key-parity.test.ts` complements the in-memory
`Map`-based concurrency test in
[`packages/db/test/open-pr-head-concurrency.test.ts`](../../packages/db/test/open-pr-head-concurrency.test.ts)
with a disposable PostgreSQL integration test built on the existing
`startSnapshotAdmissionFixture` helper.

## What the test proves

1. **Database key parity:** Admits a synthetic capture through
   `openCommitSnapshotStore`, reads the persisted `commit_snapshots` and
   `review_runs` rows from PostgreSQL, feeds the persisted tenant, installation,
   pull request, head SHA, and snapshot ID into `recoverOpenPullRequestHead`, and
   asserts that the key passed to `admitOnce` equals the trigger-assigned
   `review_runs.idempotency_key` (migration 0019) byte-for-byte.
2. **Reuse across store reopen and webhook retry:** Opens a fresh
   `openTenantDatabase` pool and `openCommitSnapshotStore` against the same
   disposable cluster, repeats the identical capture as a webhook retry, and
   asserts `replayed: true` with the same `runId` and `snapshotId`.
3. **Distinct key for a second head:** Admits a second head SHA on the same pull
   request and asserts a new `runId`, a new `snapshotId`, the same
   `pull_request_id`, a distinct `review_runs.idempotency_key`, and key parity
   with `recoverOpenPullRequestHead` for that second head. The pull request has
   exactly two `review_runs` rows.
4. **Wrong installation rejected before admission:** Returns a different
   installation ID from `resolveSnapshot` and asserts that
   `recoverOpenPullRequestHead` returns `{ status: 'snapshot-mismatch' }` and
   never invokes `admitOnce`.

## Fixture flags

The suite is skipped unless one of the existing database fixture flags is set:

- `CTR_FIXTURE_TESTS=1`: enables the owned disposable PostgreSQL fixture suites
  independently of `DATABASE_URL`.
- `DB_TESTS_REQUIRED=1`: requires database test suites to run instead of
  skipping them.
- `CTR_TEST_PG_BINDIR`: optional path selecting the PostgreSQL binary directory
  for the disposable fixture.

These flags are declared on `@ctr/db#test` in `turbo.json` and participate in
its cache key. In environments without PostgreSQL binaries or Docker, the test
is skipped locally and runs in CI jobs where the fixture flags and binaries are
configured.

## Scope boundary: key parity is not crash-safe live enqueue

Proving that `recoverOpenPullRequestHead` derives the same key string as
`review_runs.idempotency_key` does **not** prove crash-safe live workflow
enqueue:

- No migrations or new admission services are introduced here.
- A persisted `review_runs` row alone does not guarantee that a workflow was
  enqueued on Temporal or survived a process crash between database commit and
  queue handoff.
- The test does not exercise live GitHub inventory pagination, installation
  access checks, draft filtering, concurrent multi-worker scheduling, or
  production webhook delivery.

Before production activation of open-PR sweep recovery, operations and the
worker maintainer still need to supply authoritative inventory discovery,
scheduling configuration, and a crash-safe atomic admission and durable workflow
handoff shared with webhook processing.
