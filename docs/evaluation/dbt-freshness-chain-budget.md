# dbt exposure freshness chain budget

`compareDbtFreshnessChainBudgets` compares caller-decoded base and head manifests with explicit per-exposure maximum staleness objectives. It walks normalized dependency edges from each exposure to its sources, adds the declared source freshness threshold and each intervening model's caller-supplied maximum refresh delay, then retains a deterministic worst source and route. It reports an objective only when a complete base bound met its objective and the complete head bound crosses it, so an unchanged source threshold can still produce a finding when a materialization schedule changes.

The local replay fixture is `fixtures/evaluation/dbt-freshness-chain-budget-v1/corpus.json`. Run it with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-freshness-chain-budget.test.ts
```

The fixture has one clean case, one defect case and one unknown schedule case. Clean and defect labels are independent of computed findings and scored by exact exposure, source and base/head route witness. Replay produced precision 1.0 and recall 1.0 (1 true positive, 0 false positives, 0 false negatives); the unknown case is retained outside the scored denominator.

## Limits

- Results remain `model_inferred`; the comparator does not run dbt, inspect SQL, read customer data, query a warehouse or establish observed freshness.
- Callers must supply complete dependency edges, effective source freshness thresholds, explicit exposure objectives and maximum refresh delays for every intervening model. Missing thresholds, schedules, edges, unresolved nodes and cycles make the bound incomplete and appear in diagnostics.
- The local synthetic replay does not establish performance on external evaluations or justify a release floor. Those evaluations and release decisions remain open.
