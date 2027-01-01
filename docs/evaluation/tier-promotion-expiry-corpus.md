# Tier promotion expiry synthetic corpus v1

`fixtures/evaluation/tier-promotion-expiry-corpus-v1/corpus.json` contains offline, synthetic cache routes with independent expected labels. The replay calls `reviewCachePromotionLifetime` from `packages/evidence/src/cache-promotion-lifetime.ts` unchanged. Labels are authored from route timing and policy: each route is labeled as a freshness extension, preserved freshness/equality, inherited remaining lifetime, promotion after source expiry, or unavailable timing as applicable.

The fixed-duration boundary cases hold the destination TTL at 3 seconds and use a source deadline of 12,000 ms. A promotion at 8,999 ms ends at 11,999 ms; at 9,000 ms it ends exactly at 12,000 ms; at 9,001 ms it ends at 12,001 ms and is a confirmed 1 ms extension. The late case promotes at 12,001 ms and is labeled after-expiry even though the destination deadline exceeds the source deadline by 3,001 ms. The corpus also covers mixed units, inherited remaining lifetime, unknown source timing, and the same key on independent routes.

Run from the repository root with one Vitest worker:

```sh
pnpm --filter @ctr/evidence exec vitest run test/tier-promotion-expiry-corpus.test.ts --maxWorkers=1
```

Expected observations and actual observations are matched one to one by case ID, route ID, key, code, and any available source deadline, destination deadline, and excess milliseconds. Unmatched observations are false positives; unmatched labels are misses. Precision is TP/(TP+FP), and recall is TP/(TP+misses); an empty denominator is defined as 1. The eight observations currently score 8 TP, 0 FP, 0 misses, precision 1, and recall 1. The test changes one expected label and verifies the resulting 7 TP, 1 FP, 1 miss, precision 7/8, and recall 7/8.

This is a small local synthetic replay, not an estimate of ScaleArchitect quality. It does not use external datasets, a specialist model, GitHub, live cache systems, or the external evaluation harness. It sets no quality floor and adds no CI gate. External dataset coverage, owner-approved quality floors, and regression-gate decisions remain open for the evaluation owners.
