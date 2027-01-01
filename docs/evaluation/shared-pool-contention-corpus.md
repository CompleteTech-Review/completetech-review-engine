# Shared pool contention corpus v1

`fixtures/evaluation/shared-pool-contention-corpus-v1/corpus.json` replays five
complete per-group labels across four cases, plus two unavailable cases. The
cases cover fixed individual wave counts while shared demand rises, a second
pool determining the maximum, separate dispatch groups reusing capacity, and
zero work. Unknown pool membership is reported as inconclusive; inconsistent
capacities are rejected by the assessor and counted separately as unavailable.

The Vitest replay hand-labels each complete group identity with its before and
after wave counts and delta. It compares each result one to one, and cross-checks
the wave counts by explicitly filling capacity slots in a test-only oracle.
Local identity scoring is 5 true positives, 0 false positives, and 0 misses
(precision `1.0`, recall `1.0`). A deliberately corrupted identity set scores 4
true positives, 1 false positive, and 1 miss (precision `0.8`, recall `0.8`).
The two unavailable cases are reported independently: one unknown membership and
one inconsistent capacity. These are local fixture results, not latency
measurements or a quality floor.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/shared-pool-contention-corpus.test.ts --maxWorkers=1
```

The assessment is an analytical wave lower bound based on supplied counts,
capacities, and groups. It does not establish runtime pool configuration or
measured latency. External evaluations and quality floors remain unavailable.
