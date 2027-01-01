# Browser flow alternative parity

`browser-flow-alternative-parity-v1` compares PlatformScout's two existing
prerequisite-support representations against the same independently labelled
synthetic browser matrix:

- `checkBrowserCompoundFeatureSupport` (compound operations)
- `assessBrowserTargetIntersection` (individual primary usages and flows with
  fallback path alternatives)

All checks run entirely offline on fixture tables in
`fixtures/evaluation/browser-flow-alternative-parity-v1/corpus.json` with no
network access or browser execution.

## Coverage and labels

1. **No-fallback flow (`no-fallback-checkout`)**: encodes `api.core`, `api.pay`,
   and `api.receipt` both as a compound operation and as individual primary
   usages with no fallback paths against a complete, unflagged 15-entry table
   over five targets (`northstar@1`, `northstar@2`, `southstar@1`, `eaststar@7`,
   `eaststar@8`). Both representations agree on every determinate `supported`
   and `incompatible` verdict, target version, and blocking feature identity.
2. **Alternative flow (`alternative-checkout`)**: pairs two usages with
   declared fallback paths (`pay-alt-wallet` requiring `api.wallet` + `api.token`,
   and `receipt-alt-print` requiring `api.print`). The test independently
   enumerates all 4 complete path combinations as compound operations and checks
   that the union of their `supported` targets (`eaststar@7`, `eaststar@8`)
   matches the flow projection's `supported` targets.
   - Cross-version split: `northstar@1` supports `api.wallet` and `api.receipt`
     while `northstar@2` supports `api.token` and `api.print`, so neither version
     supports a complete flow and both stay `incompatible` on usage index `0`.
   - Missing entry: `southstar@1` satisfies usage `0` via `pay-alt-wallet` and
     lacks a table entry for `api.print` on usage `1`, leaving the flow
     `unresolved` while retaining the missing feature identity.

## Local scoring

`packages/evidence/test/browser-flow-alternative-parity.test.ts` scores complete
determinate labels one to one (flow ID, target browser and version, status, and
blocking feature identities):

- No-fallback flow (compound and intersection): 5 true positives, 0 false
  positives, 0 false negatives (precision `1.00`, recall `1.00`).
- Alternative flow projection: 4 true positives, 0 false positives, 0 false
  negatives (precision `1.00`, recall `1.00`), with 1 `unresolved` result
  reported separately and excluded from both denominators.
- Scorer sanity check: corrupting one expected target version produces 3 true
  positives, 1 false positive, and 1 false negative (precision `< 1`,
  recall `< 1`).

## Command and limits

Run the test with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/browser-flow-alternative-parity.test.ts --maxWorkers=1
```

These metrics cover only this fixed synthetic fixture table. External
evaluations, production thresholds, quality floors, and agent behavior remain
unchanged.
