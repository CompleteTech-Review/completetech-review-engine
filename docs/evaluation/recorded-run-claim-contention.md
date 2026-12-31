# Recorded evaluation claim contention

`packages/evaluation/test/recorded-run-contention.integration.test.ts` uses the
owned disposable PostgreSQL evaluation fixture and two synthetic tenants. A
controlled `TenantDatabase` wrapper waits after the first claim transaction
returns, which means the claim is committed while the first caller is paused.
The concurrent caller must then receive `busy`.

The first scenario releases the claimant, waits for its completed commit, and
retries with identical recordings. It checks replay of the same ordered case
evidence, one run row, two result rows, a stable lease epoch, and isolation from
the other tenant. The second scenario repeats the contention with a valid
recording whose elapsed score input differs. After the original commit, retrying
that evidence must return `conflict`; the committed run, epoch, and result set
remain unchanged.

Run with the repository's owned disposable PostgreSQL fixture:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/evaluation exec vitest run test/recorded-run-contention.integration.test.ts --maxWorkers=1
```

These assertions cover offline storage contention and replay. Live replay,
provider selection, and schema changes remain outside this test and require
separate owner decisions or work.
