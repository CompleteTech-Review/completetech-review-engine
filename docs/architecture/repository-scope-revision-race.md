# Competing repository scope updates on the same revision

`packages/db/test/repository-scope-revision-race.test.ts` uses the disposable
PostgreSQL lifecycle fixture (`startInstallationLifecycleFixture`) and two
independent restricted installation control stores to test competing
authoritative repository inventories submitted against the same revision.

Unlike `packages/db/test/installation-delivery-contention.test.ts`, which
submits identical duplicate suspension and reactivation deliveries, this test
uses distinct delivery UUIDs and distinct membership sets after seeding three
bound repositories (`301`, `302`, `303`) at revision `1`:

- Both restricted stores read revision `1` before either applies.
- Both `apply` calls are released together against revision `1`:
  - Candidate A retains `301` renamed to `installation-org/alpha-a` and `302`,
    removing `303`.
  - Candidate B retains `301` renamed to `installation-org/alpha-b` and `303`,
    removing `302`.
- Regardless of which call acquires the installation row lock first, exactly
  one call returns `{ status: 'applied', revision: '2', state: 'active' }` and
  the stale competing call rejects with `InstallationControlDatabaseError`
  (`reason: 'unavailable'`).
- Readback from both stores and SQL matches the winning observation exactly:
  the loser's removed repository is not partially restored, the loser's rename
  spelling does not apply, repository `301` keeps its original database UUID
  identity, and only the seed and winning receipts exist.
- The test then recaptures revision `2`, applies a fresh removal at revision
  `3` keeping only the winner's renamed repository `301`, and replays the
  winning receipt from revision `2`. The replay returns the original durable
  result without changing revision `3`, restoring removed membership, or adding
  another receipt.

## Scope and limits

This test exercises the database-level `installation_lifecycle_apply`
serialization and receipt contract on a disposable PostgreSQL fixture. It does
not configure an operator grant, call external GitHub APIs, test automatic
webhook delivery/routing, or modify database migrations.

Run the owned disposable PostgreSQL test where PostgreSQL binaries are
available:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/repository-scope-revision-race.test.ts --maxWorkers=1
```
