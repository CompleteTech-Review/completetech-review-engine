# Repository scope removal and restoration

The owned PostgreSQL test `packages/db/test/repository-scope-restoration.test.ts`
extends the disposable installation fixture pattern from
`packages/db/test/removed-repository-review-gates.test.ts` across removal and
later authoritative re-addition of the same numeric repository.

Using the installation lifecycle control store, snapshot admission store, and
mock review execution store, the test verifies:

- An initial complete two-repository observation (`301` and `302`) applies as
  revision `1` and admits captures for both repositories.
- A subsequent complete observation removing repository `301` applies as
  revision `2`. While absent, fresh snapshot admission for `301` is refused
  with `missing_binding` and creates no snapshot row, and a pre-removal capture
  is refused before invoking mock execution. The unaffected repository (`302`)
  continues to admit and execute.
- A later complete observation re-adding numeric repository `301` applies as
  revision `3`. Tenant, organization, installation, and internal repository IDs
  remain unchanged, and a fresh head for `301` is eligible for snapshot
  admission and mock execution. Repository `302` remains usable.
- Delayed replay of the original removal delivery against revision `3` returns
  the historical `{ status: 'replayed', revision: '2', state: 'active' }`
  receipt without altering revision `3` or revoking the restored binding, and a
  subsequent fresh head remains eligible. A new delivery presenting a stale
  revision is rejected with `unavailable` and makes no change.
- `installation_lifecycle_receipts` contains exactly three immutable receipts
  (revisions `1`, `2`, and `3`) with matching expected revisions, observed
  repository membership, and PostgreSQL-computed `observation_sha256` hashes.

This test leaves production code and database schema unchanged. It does not
cover hosted GitHub delivery or routing, automatic enforcement, or policy
decisions about resuming pre-removal runs.

Run the owned disposable PostgreSQL case with:

```sh
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/db exec vitest run test/repository-scope-restoration.test.ts --maxWorkers=1
```
