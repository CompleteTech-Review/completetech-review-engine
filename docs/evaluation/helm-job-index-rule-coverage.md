# Helm Job index rule coverage corpus v1

`fixtures/evaluation/helm-job-index-rule-coverage-v1/corpus.json` is a fixed offline replay for `inspectHelmJobIndexRuleCoverage`. The defect case has alternative success rules: the first cannot omit required index 2 while meeting its count, and the second can, with the deterministic witness selecting indexes 0 and 1. The independent clean case has an all-index rule that includes its required index. A partial render remains unknown and is excluded from scoring.

The replay compares exact labels including template path, document index, namespace, required index, rule index, and selected indexes. On the conclusive local cases it records precision **1.00** and recall **1.00** (one true positive, zero false positives, zero false negatives). The partial-render case is separately counted as unknown.

Replay with one worker:

```bash
pnpm --filter @ctr/evidence exec vitest run test/helm-job-index-rule-coverage.test.ts --maxWorkers=1
```

The analysis uses only normalized render data, declared completion counts, explicit required index ranges, and success rules. It does not simulate a Job or infer application requirements. Large intervals are kept as ranges for feasibility and for the witness selection; indexes are never expanded. Results are `static_tool` evidence. These fixture measurements do not establish cluster behavior or an external evaluation floor.
