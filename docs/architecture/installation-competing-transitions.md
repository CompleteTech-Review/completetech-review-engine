# Competing installation lifecycle transitions

`packages/db/test/installation-competing-transitions.test.ts` extends the
lifecycle race coverage in
[`installation-delivery-contention.md`](installation-delivery-contention.md)
from duplicate delivery IDs to distinct deliveries competing for the same
observed revision.

## Scenarios covered

Using `startInstallationLifecycleFixture` with two independent installation
control stores and a promise barrier, the suite covers:

1. **Suspension vs. different metadata snapshot (from active revision `0`):**
   - Concurrent release accepts either legitimate winner (`applied`, revision
     `1`) and rejects the other with `unavailable`.
   - Deterministic arrival-order runs (`suspension-first`, `metadata-first`)
     verify both outcomes regardless of lock scheduling.
   - Checks exactly one new revision and receipt, repository bindings and
     `repositories` rows matching only the winner, `webhook_installation_routes`
     empty when suspended, `suspended_at` null when active, and no partial writes
     from the stale delivery.
   - Replays the winning request on the other store (`replayed`, revision `1`)
     and verifies the loser cannot reuse its stale binding.

2. **Deletion vs. reactivation (from suspended revision `1`):**
   - Concurrent release accepts either legitimate winner (`applied`, revision
     `2`) and rejects the other with `unavailable`.
   - Deterministic arrival-order runs (`deletion-first`, `reactivation-first`)
     verify both outcomes.
   - Checks exactly two total receipts (initial suspension at revision `1` plus
     only the winner at revision `2`), repository bindings matching only the
     winner, and no partial writes from the stale delivery.
   - Replays the winning request on the other store (`replayed`, revision `2`)
     and verifies the loser cannot reuse its stale binding.
   - When deletion wins, verifies that a fresh reactivation delivery using the
     current `deleted` binding at revision `2` is rejected with `unavailable`,
     keeping the installation `deleted` with no repository bindings or routes.

## Disposable PostgreSQL fixture command

The suite is skipped unless `CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1`. To
run it against an owned disposable PostgreSQL instance (with PostgreSQL binaries
available on `PATH` or via `CTR_TEST_PG_BINDIR`):

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/installation-competing-transitions.test.ts --maxWorkers=1
```

If PostgreSQL binaries live outside `PATH`, pass `CTR_TEST_PG_BINDIR=/path/to/bin`
alongside `CTR_FIXTURE_TESTS=1`.

## Scope and limitations

This suite exercises only the database control capability and migration `0034`
in a disposable local PostgreSQL cluster with synthetic installations. It does
not edit schemas, use real installations or production access, or cover webhook
ingress, initial binding provisioning, routing authority, or active review
cancellation.
