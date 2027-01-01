# CostWise rate revision corpus

`rate-revision-corpus-v1` is a fictional, offline evaluation of
`compareTokenRateRevisionImpact`. Its fixed workloads cover output growth that
outweighs input savings, an exactly offsetting change, equivalent prices written
with different denominators, and a zero workload. Missing prices and
incompatible currencies remain diagnostics and are excluded from the measured
comparison count.

The Vitest suite checks independently authored exact rational input, output, and
combined changes for each measured workload and revision pair. It scores only
positive combined cost changes, matching each case and pair ID one to one. The
corpus has 4 measured pairs: 1 true positive, 0 false positives, and 0 misses;
precision and recall are both 1. A changed pair label produces one miss and one
extra. The four unavailable or non-increase outcomes do not count as positives.

Run the local evaluation with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/rate-revision-corpus.test.ts --maxWorkers=1
```

These measurements describe only the synthetic rates and workloads in this
corpus. They do not use price lookups, integrate billing, charge usage, establish
a production evaluation floor, or change release thresholds.
