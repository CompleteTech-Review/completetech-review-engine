# ResilienceGuard backoff cap transitions v1

The fictional policies in
`fixtures/evaluation/backoff-cap-transition-corpus-v1/corpus.json` exercise
`compareRetryBackoffCapReachability` offline. The test builds the waits before
attempts 2 through N, multiplying each delay and clipping it at the cap. It
checks both sequences and the labels independently of the production evaluator.

At five attempts, doubling 8 ms gives 8, 16, 32, 64 ms. Removing one attempt
loses the cap. The same 8, 16, 32 ms result is clean if the previous schedule
also fell short. Other cases vary the multiplier, restore reachability, start
at the cap, keep delays constant or leave no retry opportunities.

Across 11 comparisons, all 5 losses matched and all 6 clean cases stayed
silent. Each match consumes one complete diagnostic for the same case,
including policy identity, both sources, timing evidence and version.
With 0 false positives and 0 misses, precision and recall were both 1.0.
Changing one expected identity left 4 matches, 1 false positive and 1 miss,
giving 0.8 for both rates. Full jitter and unresolved defaults each produced
an inconclusive result and were excluded from scoring.

Run from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/backoff-cap-transition-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

These measurements cover only the synthetic static comparisons. The external
corpus, live specialist evaluation, owner-set quality floor and regression
gate remain outside this replay.
