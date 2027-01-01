# Token cache rate impact evaluation

`compareTokenCacheRateImpact` prices only the model revisions, token counts and cache-read rates supplied by its caller. Each before and after side separates uncached input, explicitly cached input and output. It does not infer cache hits or consult runtime, account, processor or live pricing state.

The local fixture at `fixtures/evaluation/token-cache-rate-impact-v1/corpus.json` contains one independently labeled clean case, two defect cases with exact diagnostic witnesses, and one unknown missing-price case. Replay it with:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/token-cache-rate-impact.test.ts
```

Scoring matches diagnostic witnesses exactly. The two labeled defects yield 2 true positives, 0 false positives and 0 misses: precision 1.00 and recall 1.00. The clean case yields no witness. The unknown case is reported separately and excluded from both denominators. This small local fixture is a contract check, not an external evaluation or a release floor.

Limits: caller-supplied rates and cached-token counts are arithmetic inputs, not observed billing data. The owner must define any external evaluation, release floor or runtime export policy.
